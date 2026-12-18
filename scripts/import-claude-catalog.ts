import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { prisma } from "../src/config/database";
import { slugify } from "../src/utils/text";

type Row = { l1?: string; l2?: string; b?: string; n?: string; p?: string; alt?: string; at?: Record<string, unknown>; sp?: string; w?: string; c?: string; o?: string; nt?: string; raw?: string };
const file = resolve(process.argv[2] || "scripts/data/Tra cứu hàng hóa CNTT.html");
const commit = process.argv.includes("--commit");
const s = (v: unknown) => String(v ?? "").trim();
const attrCode = (v: string) => "claude_" + (slugify(v).replace(/-/g, "_").slice(0, 85) || "attribute");
const keyOf = (r: Row) => createHash("sha256").update([r.l1,r.l2,r.b,r.n,r.p,r.raw].map(s).join("|").toLocaleLowerCase("vi")).digest("hex").slice(0,24);
const slug = (name: string, suffix: string) => (slugify(name).slice(0,145) + "-" + suffix).slice(0,180);
function readRows(): Row[] {
  if (!existsSync(file)) throw new Error("Không tìm thấy file HTML: " + file);
  const html = readFileSync(file, "utf8");
  const match = html.match(/const\s+D\s*=\s*(\[[\s\S]*?\])\s*;\s*(?:const|let|function)/);
  if (!match) throw new Error("Không tìm thấy mảng const D trong HTML.");
  return JSON.parse(match[1]) as Row[];
}
function isNote(r: Row) {
  const t = (s(r.n) + " " + s(r.raw) + " " + s(r.nt)).toLocaleLowerCase("vi");
  return /ups\\s*bh\\s*36\\s*tháng\\s*cấp\\s*co\\s*\\/?\\s*cq/.test(t) || (/cấp\\s*co\\s*\\/?\\s*cq/.test(t) && /bh\\s*36\\s*tháng/.test(t));
}
function canonicalRow(r: Row) {
  // The HTML "i" field is only a display index, not product data.
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, sort(v)])
      );
    }
    return value;
  };
  const { i: _displayIndex, ...data } = r as Row & { i?: number };
  return JSON.stringify(sort(data));
}
async function main() {
  const all = readRows();
  const eligible = all.filter(r => s(r.n) && !isNote(r));
  const unique = new Map<string, Row>();
  let duplicateExact = 0;
  for (const row of eligible) {
    const key = keyOf(row);
    const previous = unique.get(key);
    if (!previous) {
      unique.set(key, row);
      continue;
    }
    if (canonicalRow(previous) !== canonicalRow(row)) {
      throw new Error("Khóa nguồn trùng nhưng nội dung khác nhau; dừng để đối soát: " + s(row.n) + " (khóa " + key + ").");
    }
    duplicateExact++;
    console.warn("Loại bản ghi trùng hoàn toàn: " + s(row.n) + " (giữ bản ghi xuất hiện trước).");
  }
  const rows = [...unique.values()];
  console.log("===== CLAUDE CATALOG =====");
  console.log("Dòng HTML: " + all.length + " | Sản phẩm duy nhất: " + rows.length + " | Bản ghi trùng hoàn toàn loại bỏ: " + duplicateExact + " | Ghi chú/dịch vụ bị loại: " + (all.length-eligible.length));
  console.log("Nhóm cấp 1: " + new Set(rows.map(r => s(r.l1) || "Sản phẩm khác")).size + " | Nhóm cấp 2: " + new Set(rows.map(r => s(r.l1)+"::"+(s(r.l2)||"Sản phẩm khác"))).size);
  console.log(commit ? "CHẾ ĐỘ GHI DB (--commit)" : "DRY RUN: chưa ghi MariaDB.");
  if (!commit) return;
  const warehouse = await prisma.warehouses.findFirst({where:{is_active:true},orderBy:{id:"asc"}});
  if (!warehouse) throw new Error("Không có kho đang hoạt động; dừng import.");
  const categories = new Map<string,bigint>();
  async function category(name:string,parent:bigint|null,level:string) {
    const key = (parent ? String(parent) : "root") + "::" + name;
    if (categories.has(key)) return categories.get(key)!;
    let c = await prisma.categories.findFirst({where:{name,parent_id:parent}});
    if (!c) c = await prisma.categories.create({data:{name,parent_id:parent,slug:slug(name,"claude-"+level+"-"+createHash("sha1").update(key).digest("hex").slice(0,7)),is_active:true,sort_order:200}});
    else if (!c.is_active) c = await prisma.categories.update({where:{id:c.id},data:{is_active:true}});
    categories.set(key,c.id); return c.id;
  }
  const brands = new Map<string,bigint>();
  async function brand(name:string) {
    if (!name) return null;
    if (brands.has(name)) return brands.get(name)!;
    let b = await prisma.brands.findFirst({where:{name}});
    if (!b) b = await prisma.brands.create({data:{name,slug:slug(name,"claude")}});
    brands.set(name,b.id); return b.id;
  }
  const attrs = new Map<string,bigint>();
  async function attribute(name:string) {
    const code=attrCode(name); if(attrs.has(code)) return attrs.get(code)!;
    const a=await prisma.product_attributes.upsert({where:{code},update:{name,data_type:"TEXT",is_active:true,is_filterable:true},create:{code,name,data_type:"TEXT",is_active:true,is_filterable:true}});
    attrs.set(code,a.id); return a.id;
  }
  let created=0,updated=0,skippedExisting=0,conflicts=0,failed=0;
  for (const r of rows) {
    const name=s(r.n).slice(0,300), key=keyOf(r), sku="CLAUDE-"+key;
    try {
      const parent=await category(s(r.l1)||"Sản phẩm khác",null,"l1");
      const categoryId=await category(s(r.l2)||"Sản phẩm khác",parent,"l2");
      const brandId=await brand(s(r.b));
      const owner=await prisma.product_identifiers.findFirst({where:{identifier_type:"SKU",identifier_value:sku},select:{product_id:true}});
      // Conservative guard for an earlier import using a different SKU scheme.
      // Do not auto-merge by name/P-N; skip and leave the candidate for review.
      if (!owner) {
        const candidate=await prisma.products.findFirst({where:{name,brand_id:brandId,deleted_at:null},select:{id:true}});
        if (candidate) { skippedExisting++; console.warn("Bỏ qua để đối soát sản phẩm đã tồn tại: "+name+" (ID "+candidate.id+")"); continue; }
      }
      await prisma.$transaction(async tx => {
        const product=owner ? await tx.products.update({where:{id:owner.product_id},data:{name,category_id:categoryId,...(brandId?{brand_id:brandId}:{}),description:s(r.raw)||name,short_description:(s(r.sp)||name).slice(0,490),model:s(r.p)||undefined,status:"ACTIVE"}}) : await tx.products.create({data:{name,slug:slug(name,key),category_id:categoryId,brand_id:brandId,description:s(r.raw)||name,short_description:(s(r.sp)||name).slice(0,490),model:s(r.p)||null,status:"ACTIVE",product_prices:{create:{price_visibility:"HIDDEN"}},product_inventory:{create:{warehouse_id:warehouse.id,quantity:0}}}});
        if (!owner) await tx.product_identifiers.create({data:{product_id:product.id,identifier_type:"SKU",identifier_value:sku,is_primary:true}});
        for (const id of [...(s(r.p)?[{type:"PART_NUMBER" as const,value:s(r.p)}]:[]),...(s(r.alt)?[{type:"OTHER" as const,value:s(r.alt)}]:[])]) {
          const found=await tx.product_identifiers.findFirst({where:{identifier_type:id.type,identifier_value:id.value}});
          if (!found) await tx.product_identifiers.create({data:{product_id:product.id,identifier_type:id.type,identifier_value:id.value.slice(0,200),is_primary:false}});
          else if(found.product_id!==product.id) conflicts++;
        }
        const values:Array<[string,string]>=Object.entries(r.at||{}).map(([k,v])=>[s(k),s(v)]).filter(x=>x[0]&&x[1]);
        if(s(r.w)) values.push(["Bảo hành",s(r.w)]);
        values.push(["Tình trạng",s(r.c)||"Mới 100%"]);
        if(s(r.o)) values.push(["Xuất xứ",s(r.o)]); if(s(r.nt)) values.push(["Ghi chú",s(r.nt)]);
        for(const [label,value] of values) {
          const aid=await attribute(label);
          await tx.category_attributes.upsert({where:{category_id_attribute_id:{category_id:categoryId,attribute_id:aid}},update:{},create:{category_id:categoryId,attribute_id:aid,is_required:false}});
          await tx.product_attribute_values.upsert({where:{product_id_attribute_id:{product_id:product.id,attribute_id:aid}},update:{value_text:value,value_number:null,value_boolean:null},create:{product_id:product.id,attribute_id:aid,value_text:value}});
        }
        if(!await tx.product_prices.findUnique({where:{product_id:product.id}})) await tx.product_prices.create({data:{product_id:product.id,price_visibility:"HIDDEN"}});
        if(!await tx.product_inventory.findUnique({where:{product_id_warehouse_id:{product_id:product.id,warehouse_id:warehouse.id}}})) await tx.product_inventory.create({data:{product_id:product.id,warehouse_id:warehouse.id,quantity:0}});
      },{maxWait:10000,timeout:30000});
      if(owner) updated++; else created++;
    } catch(e) { failed++; console.error("Lỗi "+name+": "+(e instanceof Error?e.message:String(e))); }
  }
  console.log("Tạo mới: "+created+" | Cập nhật bằng SKU nguồn: "+updated+" | Bỏ qua để đối soát: "+skippedExisting+" | Mã định danh trùng bị bỏ qua: "+conflicts+" | Lỗi: "+failed);
  console.log("Không xóa sản phẩm; không ghi đè giá/tồn kho; tồn kho mới = 0.");
  if(failed) process.exitCode=2;
}
main().catch(e=>{console.error("Import failed:",e);process.exitCode=1;}).finally(async()=>{await prisma.$disconnect();});