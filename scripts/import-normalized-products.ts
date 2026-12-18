import "dotenv/config";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const prisma = new PrismaClient();
const args = process.argv.slice(2);
const fileArgument = args.find(value => !value.startsWith("--"));
const filePath = resolve(fileArgument ?? "Book1_CHUAN_HOA_V2.xlsx");
const commit = args.includes("--commit");

type RowProduct = {
  sourceRow: number;
  sourceNo: number;
  name: string;
  description: string;
  category: string;
  productType: string;
  brand?: string;
  model?: string;
  partNumber?: string;
  condition: string;
  commitment?: string;
  attributes: Record<string, string>;
};

const normalize = (value: string) => value.normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const slugify = (value: string) => normalize(value).replace(/\s+/g, "-").slice(0, 280) || "san-pham";

const headerAliases: Record<string, string[]> = {
  STT_goc: ["STT nguồn", "STT gốc", "STT", "Source ID"],
  Ten_hien_thi: ["Tên hiển thị", "Tên sản phẩm chuẩn", "Tên sản phẩm", "Tên"],
  Danh_muc_chuan: ["Danh mục chuẩn", "Danh mục", "Nhóm danh mục"],
  Loai_san_pham_chuan: ["Loại sản phẩm chuẩn", "Loại sản phẩm", "Nhóm sản phẩm"],
  Mo_ta_chi_tiet_goc: ["Mô tả chi tiết gốc", "Mô tả gốc", "Mô tả nguồn", "Mô tả"],
  Thuong_hieu: ["Thương hiệu", "Hãng"],
  Model_trich_xuat: ["Model trích xuất", "Model"],
  Part_Number_Ma_hang: ["Part Number", "P/N", "Mã hàng", "Mã sản phẩm"],
  Tinh_trang_hang: ["Tình trạng hàng", "Tình trạng sản phẩm", "Tình trạng"],
  Cam_ket_Thong_tin_bo_sung: ["Cam kết", "Thông tin bổ sung", "Cam kết / thông tin bổ sung"],
  Dung_luong: ["Dung lượng", "Capacity"],
  Don_vi: ["Đơn vị", "Unit"],
  Chuan_ket_noi: ["Chuẩn kết nối", "Giao tiếp", "Interface"],
  Toc_do: ["Tốc độ", "Bus", "Speed"],
  Phan_loai_su_dung: ["Phân loại sử dụng", "Workload"],
  Kich_thuoc_Form_Factor: ["Kích thước / Form Factor", "Form Factor", "Kích thước"]
};

function valueOf(row: ExcelJS.Row, headers: Map<string, number>, name: string): string {
  const candidates = [name, ...(headerAliases[name] ?? [])];
  for (const candidate of candidates) {
    const index = headers.get(normalize(candidate));
    if (!index) continue;
    const cell = row.getCell(index);
    const value = String(cell.text || cell.value || "").trim();
    if (value) return value;
  }
  return "";
}

function detectBrand(raw: string): string | undefined {
  const t = raw.toLowerCase();
  if (/windows|win(?:dows)? server|sql server|microsoft office/.test(t)) return "Microsoft";
  if (/creative cloud|photoshop|acrobat pro/.test(t)) return "Adobe";
  if (/autocad|revit|inventor|3ds max/.test(t)) return "Autodesk";
  const known = [
    "Western Digital", "WatchGuard", "Fuji Xerox", "Cool Storm", "SK hynix",
    "Dell", "HPE", "HP", "Lenovo", "ASUS", "Acer", "MSI", "IBM", "EMC",
    "NetApp", "Cisco", "APC", "D-Link", "Fujitsu", "Samsung", "Seagate",
    "Hiksemi", "Lexar", "Kingston", "Crucial", "Micron", "Hynix", "Broadcom",
    "Leadtek", "Star", "NVIDIA", "Intel", "AMD", "Microsoft", "Autodesk",
    "Adobe", "Corel", "SketchUp", "VMware", "Veeam", "V-Color", "Apacer",
    "Toshiba", "Kioxia", "SanDisk", "Transcend"
  ].sort((a, b) => b.length - a.length);
  const normalizedRaw = ` ${normalize(raw)} `;
  for (const brand of known) {
    const normalizedBrand = normalize(brand);
    if (normalize(raw).includes(normalizedBrand)) {
      if (brand === "HP" && normalizedRaw.includes(" hpe ")) continue;
      if (brand === "Hynix") return "SK hynix";
      return brand;
    }
  }
  return undefined;
}

function resolveCategory(raw: string, suggested: string): string {
  const t = normalize(raw);
  // Ưu tiên bản chất sản phẩm, không ưu tiên thiết bị tương thích/được dùng cho máy chủ.
  if (/windows|win pro|win svr|sql server|office|adobe|autocad|revit|inventor|3ds max|sketchup|coreldraw|creative cloud|license|licence|ban quyen|phan mem|vmware|veeam/.test(t)) return "Phần mềm & bản quyền";
  if (/o dia cung|o cung|hard drive|hard disk|solid state|\bssd\b|\bhdd\b|ultrastar|pm\d{3,}|sas drive|sata drive/.test(t)) return "Lưu trữ";
  if (/\bram\b|bo nho trong|bo nho may tinh|memory module|\brdimm\b|\budimm\b|\bsodimm\b|\bddr[345]\b/.test(t)) return "Bộ nhớ";
  if (/\bcpu\b|bo vi xu ly|processor|xeon|core i[3579]|ryzen|epyc/.test(t)) return "Bộ vi xử lý";
  if (/may in|\bprinter\b|may quet|\bscanner\b|barcode|man hinh|\bmonitor\b|keyboard|ban phim|\bmouse\b|chuot|webcam|headset/.test(t)) return "Thiết bị ngoại vi";
  if (/\bups\b|bo luu dien/.test(t)) return "Nguồn điện";
  if (/switch|router|firewall|tuong lua|access point|wifi|wi fi|module quang|transceiver|sfp/.test(t)) return "Thiết bị mạng";
  if (/card mang|network card|ethernet adapter|nic|\bhba\b|fibre channel|fiber channel|raid controller|megaraid|card do hoa|gpu|quadro|geforce|nvidia a\d/.test(t)) return "Card mở rộng";
  if (/laptop|notebook|may tinh de ban|may tram|workstation|desktop|optiplex|latitude|thinkstation|precision tower|pro tower/.test(t)) return "Máy tính";
  if (/may chu|\bserver\b|proliant|poweredge|thinksystem/.test(t) &&
      !/cable|cap|riser|heatsink|tan nhiet|fan|quat|caddy|drive cage|rail|psu|power supply|controller|hba|nic|sfp|transceiver|backplane|motherboard|mainboard|raid|tpm|memory|ram|ssd|hdd|hard drive|processor|cpu/.test(t)) return "Máy chủ";
  if (/mainboard|motherboard|system board|bo mach chu|power supply|\bpsu\b|bo nguon|heatsink|tan nhiet|\bfan\b|quat|\btpm\b|backplane|battery|pin/.test(t)) return "Bo mạch & linh kiện";
  if (/cable|cap|adapter|caddy|drive cage|rail kit|ray gan|bracket|connector|tray|riser|phu kien|gia do|chassis|bezel/.test(t)) return "Phụ kiện";
  if (suggested && suggested !== "Chưa xác định" && suggested !== "Chưa phân loại") return suggested;
  return "Sản phẩm khác";
}

function parseRows(sheet: ExcelJS.Worksheet): RowProduct[] {
  const headerRow = sheet.getRow(1);
  const headers = new Map<string, number>();
  headerRow.eachCell((cell, col) => headers.set(normalize(String(cell.text || cell.value || "")), col));
  const required = ["STT_goc", "Ten_hien_thi", "Danh_muc_chuan", "Loai_san_pham_chuan", "Mo_ta_chi_tiet_goc"];
  for (const key of required) {
    if (!valueOf(sheet.getRow(2), headers, key) && !headers.has(normalize(key))) {
      const aliases = headerAliases[key] ?? [];
      if (!aliases.some(alias => headers.has(normalize(alias)))) {
        throw new Error(`Thiếu cột bắt buộc trong Excel: ${key}. Hãy kiểm tra sheet và tiêu đề cột.`);
      }
    }
  }

  const products: RowProduct[] = [];
  for (let rowNo = 2; rowNo <= sheet.rowCount; rowNo++) {
    const row = sheet.getRow(rowNo);
    const raw = valueOf(row, headers, "Mo_ta_chi_tiet_goc");
    const name = valueOf(row, headers, "Ten_hien_thi");
    if (!raw || !name) continue;
    const sourceNo = Number(valueOf(row, headers, "STT_goc")) || rowNo;
    // STT 422 là ghi chú, không phải hàng hóa; giữ lại trong file nguồn nhưng không nhập catalog.
    if (sourceNo === 422) continue;

    const category = resolveCategory(raw, valueOf(row, headers, "Danh_muc_chuan"));
    const attributes: Record<string, string> = {};
    const add = (label: string, value: string) => { if (value) attributes[label] = value; };
    const capacity = valueOf(row, headers, "Dung_luong");
    const unit = valueOf(row, headers, "Don_vi");
    add("Dung lượng", capacity ? `${capacity}${unit}` : "");
    add("Chuẩn kết nối", valueOf(row, headers, "Chuan_ket_noi"));
    add("Tốc độ", valueOf(row, headers, "Toc_do"));
    add("Phân loại sử dụng", valueOf(row, headers, "Phan_loai_su_dung"));
    add("Kích thước / Form Factor", valueOf(row, headers, "Kich_thuoc_Form_Factor"));
    add("Loại sản phẩm", valueOf(row, headers, "Loai_san_pham_chuan"));
    const condition = sourceNo === 383
      ? "Hàng tháo máy, bảo hành 12 tháng"
      : valueOf(row, headers, "Tinh_trang_hang") || "Mới 100%";
    add("Tình trạng", condition);
    add("Cam kết", valueOf(row, headers, "Cam_ket_Thong_tin_bo_sung"));

    const rawPn = valueOf(row, headers, "Part_Number_Ma_hang");
    const pnCandidate = rawPn && rawPn !== "—" ? rawPn.replace(/[.,;]+$/, "").trim().slice(0, 200) : "";
    // Nếu ô P/N chỉ chứa tiền tố mã NVIDIA (ví dụ 900-2G133),
    // ưu tiên lấy mã đầy đủ trong mô tả gốc nếu có.
    const fullPnFromDescription = raw.match(/\b(900-[A-Z0-9]{5}-[A-Z0-9]{4}-[A-Z0-9]{3})\b/i)?.[1];
    const resolvedPn = /^900-[A-Z0-9]{5}$/i.test(pnCandidate) && fullPnFromDescription
      ? fullPnFromDescription
      : pnCandidate;
    // Các chuỗi này là chuẩn RAM/socket/tốc độ, không phải mã Part Number.
    const looksLikeSpecification = /^(?:DDR[3-5](?:[- ]?\d{3,5})?|PC[2345]-\d{4,6}|FC-LGA\d+[A-Z]?|LGA\d{3,4}|SOCKET\s*\w+)$/i.test(resolvedPn);
    const pn = resolvedPn && !looksLikeSpecification ? resolvedPn : undefined;
    products.push({
      sourceRow: rowNo,
      sourceNo,
      name: name.slice(0, 300),
      description: raw,
      category,
      productType: valueOf(row, headers, "Loai_san_pham_chuan") || "Sản phẩm khác",
      brand: valueOf(row, headers, "Thuong_hieu") || detectBrand(raw),
      model: valueOf(row, headers, "Model_trich_xuat") || undefined,
      partNumber: pn,
      condition,
      commitment: valueOf(row, headers, "Cam_ket_Thong_tin_bo_sung") || undefined,
      attributes,
    });
  }
  return products;
}

async function uniqueSlug(base: string, suffix: string) {
  const root = `${slugify(base).slice(0, 250)}-${suffix}`;
  let candidate = root.slice(0, 350);
  let n = 1;
  while (await prisma.products.findUnique({ where: { slug: candidate }, select: { id: true } })) {
    candidate = `${root}-${n++}`.slice(0, 350);
  }
  return candidate;
}

async function main() {
  if (!existsSync(filePath)) throw new Error(`Không tìm thấy file Excel: ${filePath}`);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.getWorksheet("SAN_PHAM_CHUAN")
    ?? workbook.getWorksheet("SAN_PHAM_CHUAN_HOA");
  if (!sheet) throw new Error("Không tìm thấy sheet SAN_PHAM_CHUAN hoặc SAN_PHAM_CHUAN_HOA.");
  const products = parseRows(sheet);
  const categoryCounts = Object.fromEntries([...new Set(products.map(p => p.category))]
    .map(category => [category, products.filter(p => p.category === category).length]));
  const withPn = products.filter(p => p.partNumber).length;
  const withBrand = products.filter(p => p.brand).length;
  const withAttributes = products.filter(p => Object.keys(p.attributes).length).length;

  console.log("===== KIỂM TRA DỮ LIỆU CHUẨN HÓA =====");
  console.log(`File: ${filePath}`);
  console.log(`Số sản phẩm duy nhất: ${products.length}`);
  console.log(`Có thương hiệu: ${withBrand}/${products.length}`);
  console.log(`Có Part Number: ${withPn}/${products.length}`);
  console.log(`Có thuộc tính kỹ thuật: ${withAttributes}/${products.length}`);
  console.log("Danh mục:", categoryCounts);
  const specLikePnCount = products.filter(p => {
    const rawPn = p.partNumber ?? "";
    return /^(?:DDR[3-5](?:[- ]?\d{3,5})?|PC[2345]-\d{4,6}|FC-LGA\d+[A-Z]?|LGA\d{3,4}|SOCKET\s*\w+)$/i.test(rawPn);
  }).length;
  console.log(`P/N dạng thông số đã loại khỏi trường P/N: ${specLikePnCount}`);
  if (products.some(p => p.category === "Chưa xác định")) throw new Error("Vẫn còn danh mục Chưa xác định.");

  if (!commit) {
    console.log("\nDRY RUN: Chưa ghi bất kỳ dữ liệu nào vào database.");
    console.log("Nếu số liệu và danh mục phù hợp, chạy: npx tsx scripts/import-normalized-products.ts --commit");
    return;
  }

  const warehouse = await prisma.warehouses.findFirst({ where: { is_active: true }, orderBy: { id: "asc" } });
  let unit = await prisma.units.findFirst({ where: { name: "Sản phẩm" } });
  if (!unit) unit = await prisma.units.create({ data: { name: "Sản phẩm", symbol: "sp" } });

  const categoryMap = new Map<string, bigint>();
  for (const name of [...new Set(products.map(p => p.category))]) {
    let category = await prisma.categories.findFirst({ where: { name } });
    if (!category) category = await prisma.categories.create({
      data: { name, slug: `${slugify(name).slice(0, 160)}-catalog`, is_active: true, sort_order: 200 }
    });
    else if (!category.is_active) category = await prisma.categories.update({ where: { id: category.id }, data: { is_active: true } });
    categoryMap.set(name, category.id);
  }

  const brandMap = new Map<string, bigint>();
  for (const name of [...new Set(products.map(p => p.brand).filter((v): v is string => Boolean(v)))]) {
    let brand = await prisma.brands.findFirst({ where: { name } });
    if (!brand) brand = await prisma.brands.create({ data: { name, slug: `${slugify(name).slice(0, 160)}-catalog`, is_active: true } });
    brandMap.set(name, brand.id);
  }

  const attributeNames = [...new Set(products.flatMap(p => Object.keys(p.attributes)))];
  const attributeMap = new Map<string, bigint>();
  for (const name of attributeNames) {
    const code = `catalog_${slugify(name).replace(/-/g, "_")}`.slice(0, 100);
    const attribute = await prisma.product_attributes.upsert({
      where: { code },
      update: { name, data_type: "TEXT", is_active: true, is_filterable: !["Tình trạng", "Cam kết", "Loại sản phẩm"].includes(name) },
      create: { name, code, data_type: "TEXT", is_active: true, is_filterable: !["Tình trạng", "Cam kết", "Loại sản phẩm"].includes(name) }
    });
    attributeMap.set(name, attribute.id);
  }

  let created = 0, updated = 0, skippedDuplicatePn = 0;
  const failures: string[] = [];
  const seenPns = new Map<string, number>();

  for (const product of products) {
    const categoryId = categoryMap.get(product.category)!;
    const brandId = product.brand ? brandMap.get(product.brand) ?? null : null;
    const sku = `NLS-${String(product.sourceNo).padStart(4, "0")}`;
    const existingBySku = await prisma.product_identifiers.findFirst({
      where: { identifier_type: "SKU", identifier_value: sku },
      select: { product_id: true }
    });
    // Chỉ SKU nguồn ổn định mới được phép ghép bản ghi khi đồng bộ.
    // Không ghép theo tên hoặc P/N vì hai hàng hóa khác nhau có thể trùng tên/mã.
    const productId = existingBySku?.product_id ?? null;

    const pnKey = product.partNumber ? normalize(product.partNumber).replace(/\s+/g, "") : "";
    const duplicatePnRow = pnKey ? seenPns.get(pnKey) : undefined;
    if (pnKey && duplicatePnRow !== undefined) {
      skippedDuplicatePn++;
      console.warn(`P/N đầy đủ bị trùng (vẫn giữ sản phẩm): dòng Excel ${product.sourceRow} trùng dòng ${duplicatePnRow}: ${product.partNumber}`);
    }

    try {
      const saved = await prisma.$transaction(async tx => {
        let item;
        if (productId) {
          item = await tx.products.update({
            where: { id: productId },
            data: {
              name: product.name, category_id: categoryId,
              ...(brandId ? { brand_id: brandId } : {}),
              ...(product.model ? { model: product.model } : {}), description: product.description,
              short_description: product.name.slice(0, 490), status: "ACTIVE",
              updated_at: new Date()
            }
          });
        } else {
          item = await tx.products.create({
            data: {
              name: product.name, slug: await uniqueSlug(product.name, `r${product.sourceNo}`),
              category_id: categoryId, brand_id: brandId, unit_id: unit.id,
              model: product.model ?? null, description: product.description,
              short_description: product.name.slice(0, 490), status: "ACTIVE",
              product_prices: { create: { price_visibility: "HIDDEN", currency: "VND" } },
              ...(warehouse ? { product_inventory: { create: { warehouse_id: warehouse.id, quantity: 0 } } } : {})
            }
          });
        }

        const skuOwner = await tx.product_identifiers.findFirst({ where: { identifier_type: "SKU", identifier_value: sku } });
        if (!skuOwner) await tx.product_identifiers.create({
          data: { product_id: item.id, identifier_type: "SKU", identifier_value: sku, is_primary: true }
        });
        const partOwner = product.partNumber ? await tx.product_identifiers.findFirst({
          where: { identifier_type: "PART_NUMBER", identifier_value: product.partNumber }
        }) : null;
        if (product.partNumber && !partOwner) await tx.product_identifiers.create({
          data: { product_id: item.id, identifier_type: "PART_NUMBER", identifier_value: product.partNumber, is_primary: false }
        });

        const price = await tx.product_prices.findUnique({ where: { product_id: item.id } });
        if (!price) await tx.product_prices.create({ data: { product_id: item.id, price_visibility: "HIDDEN", currency: "VND" } });
        if (warehouse) {
          const stock = await tx.product_inventory.findUnique({
            where: { product_id_warehouse_id: { product_id: item.id, warehouse_id: warehouse.id } }
          });
          if (!stock) await tx.product_inventory.create({ data: { product_id: item.id, warehouse_id: warehouse.id, quantity: 0 } });
        }

        for (const [attributeName, attributeValue] of Object.entries(product.attributes)) {
          const attributeId = attributeMap.get(attributeName)!;
          await tx.category_attributes.upsert({
            where: { category_id_attribute_id: { category_id: categoryId, attribute_id: attributeId } },
            update: {}, create: { category_id: categoryId, attribute_id: attributeId, is_required: false }
          });
          await tx.product_attribute_values.upsert({
            where: { product_id_attribute_id: { product_id: item.id, attribute_id: attributeId } },
            update: { value_text: attributeValue, value_number: null, value_boolean: null, value_json: null },
            create: { product_id: item.id, attribute_id: attributeId, value_text: attributeValue }
          });
        }
        return item;
      }, { maxWait: 10000, timeout: 30000 });
      if (productId) updated++; else created++;
      const normalizedPn = product.partNumber ? normalize(product.partNumber).replace(/\s+/g, "") : "";
      if (normalizedPn && !seenPns.has(normalizedPn)) {
        seenPns.set(normalizedPn, product.sourceRow);
      }
    } catch (error) {
      failures.push(`Dòng ${product.sourceRow} | ${product.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log("\n===== KẾT QUẢ ĐỒNG BỘ =====");
  console.log(`Đã cập nhật: ${updated}`);
  console.log(`Đã tạo mới: ${created}`);
  console.log(`Bỏ qua do P/N trùng: ${skippedDuplicatePn}`);
  console.log(`Lỗi: ${failures.length}`);
  if (failures.length) console.log(failures.join("\n"));
  console.log("Không xóa sản phẩm, không xóa tồn kho và không ghi đè giá đang có.");
}

main().catch(error => {
  console.error("Import normalized products failed:", error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
