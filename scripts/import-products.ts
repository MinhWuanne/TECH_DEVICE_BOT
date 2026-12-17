import "dotenv/config";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const prisma = new PrismaClient();
const fileArgument = process.argv.slice(2).find(argument => !argument.startsWith("--"));
const filePath = resolve(fileArgument ?? "Book1.xlsx");
const commit = process.argv.includes("--commit");

type ParsedProduct = {
  sourceRow: number;
  name: string;
  description: string;
  category: string;
  brand?: string;
  model?: string;
  partNumber?: string;
  sku: string;
  attributes: Record<string, string>;
};

const categoryRules: Array<[string, RegExp]> = [
  ["Phần mềm & bản quyền", /\bwindows\b|\boffice\b|\bsql\b|autocad|sketchup|3ds max|\brevit\b|inventor|adobe|coreldraw|creative cloud|veeam|vmware|license|licence|bản quyền|phần mềm|win\s*(?:pro|s(?:erver|vr)|10|11)/i],
  ["Máy chủ", /máy chủ|\bserver\b|proliant|poweredge|thinksystem/i],
  ["Máy tính", /máy tính xách tay|laptop|notebook|máy tính để bàn|máy trạm|workstation|desktop|\bpc\b/i],
  ["CPU", /\bxeon\b.*(?:processor|cpu|cache|ghz)|bộ vi xử lý|chíp vi xử lý|\bcpu\s+(?:intel|amd)|\bprocessor\b|\bintel core i[3579]-?\d+.*(?:tray|socket|cache)/i],
  ["RAM", /\bram\b|bộ nhớ trong|bộ nhớ máy tính|\brdimm\b|\budimm\b|\bddr[345]\b|memory module|optane persistent/i],
  ["Lưu trữ", /ổ (?:đĩa )?cứng|\bssd\b|\bhdd\b|hard drive|hard disk|solid state drive|nvme|sas drive|sata drive/i],
  ["Card đồ họa", /card (?:màn hình|đồ họa)|gpu|quadro|geforce|tesla [alrt]\d|\brtx\s*(?:a|pro)?\s*\d/i],
  ["Thiết bị mạng", /card mạng|network card|ethernet|\bswitch\b|\brouter\b|firewall|tường lửa|sfp|transceiver|module quang|mô-đun chuyển đổi quang|hba|fibre channel|fiber channel|wifi|wi-fi|d-link/i],
  ["Thiết bị ngoại vi", /màn hình|\bmonitor\b|máy in|\bprinter\b|máy quét|\bscanner\b|barcode|bàn phím|\bkeyboard\b|chuột|\bmouse\b/i],
  ["Linh kiện & phụ kiện", /power supply|bộ nguồn|nguồn dell|nguồn cho máy tính|heatsink|tản nhiệt|\bfan\b|quạt|caddy|tray|rail kit|ray gắn|bo mạch chủ|mainboard|motherboard|\bups\b|bộ lưu điện|battery|pin|cable|cáp|adapter|card mở rộng|giá đỡ|bracket|chassis|drive cage/i],
];

const knownBrands = [
  // Prefer the product manufacturer over component brands mentioned in specifications.
  "Dell", "HPE", "HP", "Lenovo", "ASUS", "Acer", "MSI", "IBM", "EMC",
  "NetApp", "Cisco", "APC", "WatchGuard", "D-Link", "Fujitsu", "Fuji Xerox",
  "Samsung", "Western Digital", "Seagate", "Hiksemi", "Lexar", "Kingston",
  "Crucial", "Micron", "SK hynix", "Hynix", "Broadcom", "Leadtek",
  "Cool Storm", "Star", "NVIDIA", "Intel", "AMD", "Microsoft", "Autodesk",
  "Adobe", "Corel", "SketchUp", "VMware", "Veeam",
];

function slugify(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 280) || "item";
}

function detectCategory(text: string): string {
  for (const [name, pattern] of categoryRules) if (pattern.test(text)) return name;
  return "Thiết bị khác";
}

function detectBrand(text: string): string | undefined {
  const label = text.match(/(?:nhà\s*sx|nhà\s*sản\s*xuất|hãng|nhãn hiệu|hiệu)\s*:\s*([A-Za-z][A-Za-z0-9 .&_-]{1,35})/i);
  if (label) {
    const value = label[1].trim().split(/[,(;]/)[0].trim();
    const known = knownBrands.find(b => value.toLowerCase().startsWith(b.toLowerCase()));
    if (known) return known === "Hynix" ? "SK hynix" : known;
    if (value.length >= 2 && value.length <= 35) return value;
  }
  const found = knownBrands.find(b => new RegExp("(?<![A-Za-z])" + b.replace(/[.*+?^{}()|[\]\\]/g, "\\$&") + "(?![A-Za-z])", "i").test(text));
  if (!found) return undefined;
  return found === "Hynix" ? "SK hynix" : found;
}

function detectPartNumber(text: string): string | undefined {
  const patterns = [
    /P\s*\/\s*N\s*[:：]?\s*([A-Z0-9][A-Z0-9._/-]{3,39})/i,
    /P\s*N\s*[:：]\s*([A-Z0-9][A-Z0-9._/-]{3,39})/i,
    /PN\/P\s*([A-Z0-9][A-Z0-9._/-]{3,39})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].replace(/[.,;:)]+$/, "").slice(0, 200);
  }
  const parenthesized = [...text.matchAll(/\(([A-Z0-9][A-Z0-9._/-]{4,39})\)/gi)];
  for (const match of parenthesized.reverse()) {
    if (/[A-Z]/i.test(match[1]) && /\d/.test(match[1])) return match[1].slice(0, 200);
  }
  return undefined;
}

function detectModel(text: string): string | undefined {
  const match = text.match(/\bmodel\s*[:：]\s*([^,;()]{2,80})/i);
  return match?.[1].trim().slice(0, 200);
}

function detectAttributes(text: string, category: string): Record<string, string> {
  const result: Record<string, string> = {};
  const capacities = [...new Set([...text.matchAll(/(?<![A-Za-z0-9])(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)(?![A-Za-z])/gi)]
    .map(m => m[1].replace(",", ".") + m[2].toUpperCase()))];
  if (capacities.length && ["Lưu trữ", "RAM", "Card đồ họa", "Máy chủ", "Máy tính", "Thiết bị khác"].includes(category)) {
    result["Dung lượng / bộ nhớ"] = capacities.slice(0, 8).join("; ");
  }
  const interfaces: string[] = [];
  for (const [name, pattern] of [
    ["NVMe", /\bNVMe\b/i], ["SAS", /\bSAS\b/i], ["SATA", /\bSATA\b/i],
    ["PCIe", /\bPCIe\s*[0-9.]*/i], ["SFP+", /\bSFP\+?\b/i],
    ["RJ45", /\bRJ45\b/i], ["Fibre Channel", /Fibre Channel|Fiber Channel/i],
  ] as Array<[string, RegExp]>) if (pattern.test(text)) interfaces.push(name);
  if (interfaces.length) result["Giao tiếp / kết nối"] = interfaces.join(", ");

  const formFactors = ["2.5\"", "3.5\"", "2.5 inch", "3.5 inch", "SFF", "LFF", "M.2 2280", "M.2 2242", "U.2"]
    .filter(value => new RegExp(value.replace(/[.*+?^{}()|[\]\\]/g, "\\$&"), "i").test(text));
  if (formFactors.length) result["Kích thước / chuẩn"] = [...new Set(formFactors)].join(", ");

  const memory = text.match(/\b(DDR[345])\b/i);
  if (memory) result["Chuẩn bộ nhớ"] = memory[1].toUpperCase();
  const speed = text.match(/\b(\d+(?:\.\d+)?)\s*(MHz|MT\/s|GT\/s|Gbps|Gb\/s|GHz)\b/i);
  if (speed) result["Tốc độ"] = speed[1] + " " + speed[2];
  const cores = text.match(/\b(\d+)\s*[- ]?core\b|\b(\d+)\s*cores\b/i);
  if (cores) result["Số lõi"] = cores[1] ?? cores[2];
  return result;
}

async function main() {
  if (!existsSync(filePath)) {
    throw new Error(`Không tìm thấy file Excel: ${filePath}. Hãy đặt Book1.xlsx trong thư mục gốc dự án hoặc truyền đường dẫn file.`);
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("File Excel không có worksheet.");

  const products: ParsedProduct[] = [];
  const seenDescriptions = new Map<string, number>();
  const duplicateRows: Array<{ row: number; duplicateOf: number }> = [];

  for (let row = 2; row <= sheet.rowCount; row++) {
    const rawValue = sheet.getRow(row).getCell(2).text || String(sheet.getRow(row).getCell(2).value ?? "");
    const description = rawValue.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
    if (!description) continue;
    const key = description.toLocaleLowerCase("vi");
    const previous = seenDescriptions.get(key);
    if (previous) {
      duplicateRows.push({ row, duplicateOf: previous });
      continue;
    }
    seenDescriptions.set(key, row);
    const category = detectCategory(description);
    products.push({
      sourceRow: row,
      name: description.slice(0, 300),
      description,
      category,
      brand: detectBrand(description),
      model: detectModel(description),
      partNumber: detectPartNumber(description),
      sku: `NLS-${String(row).padStart(4, "0")}`,
      attributes: detectAttributes(description, category),
    });
  }

  const categoryCounts = new Map<string, number>();
  for (const p of products) categoryCounts.set(p.category, (categoryCounts.get(p.category) ?? 0) + 1);
  console.log(`File: ${filePath}`);
  console.log(`Số dòng sản phẩm hợp lệ: ${products.length + duplicateRows.length}`);
  console.log(`Số sản phẩm duy nhất: ${products.length}`);
  console.log(`Dòng trùng hoàn toàn bỏ qua: ${duplicateRows.length}`);
  console.log("Phân loại:", Object.fromEntries(categoryCounts));
  console.log(`Có Part Number: ${products.filter(p => p.partNumber).length}/${products.length}`);
  console.log(`Có thương hiệu nhận diện: ${products.filter(p => p.brand).length}/${products.length}`);
  console.log(`Có thuộc tính kỹ thuật trích xuất: ${products.filter(p => Object.keys(p.attributes).length).length}/${products.length}`);
  if (duplicateRows.length) console.log("Dòng trùng:", duplicateRows);

  if (!commit) {
    console.log("\nDRY RUN: Chưa ghi dữ liệu. Chạy lại với --commit để nhập.");
    return;
  }

  const warehouse = await prisma.warehouses.findFirst({ where: { is_active: true }, orderBy: { id: "asc" } });
  if (!warehouse) throw new Error("Chưa có kho hoạt động. Hãy khởi động Backend một lần để bootstrap kho mặc định.");

  let unit = await prisma.units.findFirst({ where: { name: "Sản phẩm" } });
  if (!unit) unit = await prisma.units.create({ data: { name: "Sản phẩm", symbol: "sp" } });

  const categoryMap = new Map<string, bigint>();
  for (const name of categoryCounts.keys()) {
    let category = await prisma.categories.findFirst({ where: { name } });
    if (!category) {
      category = await prisma.categories.create({
        data: { name, slug: `${slugify(name)}-import`, is_active: true, sort_order: 200 },
      });
    }
    categoryMap.set(name, category.id);
  }

  const brandMap = new Map<string, bigint>();
  const brands = [...new Set(products.map(p => p.brand).filter((v): v is string => Boolean(v)))];
  for (const name of brands) {
    let brand = await prisma.brands.findFirst({ where: { name } });
    if (!brand) {
      brand = await prisma.brands.create({
        data: { name, slug: `${slugify(name)}-import`, is_active: true },
      });
    }
    brandMap.set(name, brand.id);
  }

  const attributeNames = [...new Set(products.flatMap(p => Object.keys(p.attributes)))];
  const attributeMap = new Map<string, bigint>();
  for (const name of attributeNames) {
    const code = `import_${slugify(name).replace(/-/g, "_")}`.slice(0, 100);
    const attribute = await prisma.product_attributes.upsert({
      where: { code },
      update: { name, data_type: "TEXT", is_active: true, is_filterable: true },
      create: { name, code, data_type: "TEXT", is_active: true, is_filterable: true },
    });
    attributeMap.set(name, attribute.id);
  }

  for (const p of products) {
    const categoryId = categoryMap.get(p.category)!;
    for (const attributeName of Object.keys(p.attributes)) {
      const attributeId = attributeMap.get(attributeName)!;
      await prisma.category_attributes.upsert({
        where: { category_id_attribute_id: { category_id: categoryId, attribute_id: attributeId } },
        update: {},
        create: { category_id: categoryId, attribute_id: attributeId, is_required: false },
      });
    }
  }

  let imported = 0;
  let skippedExisting = 0;
  let partNumbersSkipped = 0;
  const seenPartNumbers = new Set<string>();

  for (const p of products) {
    const existingSku = await prisma.product_identifiers.findFirst({
      where: { identifier_type: "SKU", identifier_value: p.sku },
      select: { id: true },
    });
    if (existingSku) {
      skippedExisting++;
      continue;
    }

    let includePartNumber = Boolean(p.partNumber);
    if (p.partNumber) {
      const pnKey = p.partNumber.toLocaleLowerCase("en");
      if (seenPartNumbers.has(pnKey)) {
        includePartNumber = false;
        partNumbersSkipped++;
      } else {
        seenPartNumbers.add(pnKey);
        const existingPartNumber = await prisma.product_identifiers.findFirst({
          where: { identifier_type: "PART_NUMBER", identifier_value: p.partNumber },
          select: { id: true },
        });
        if (existingPartNumber) {
          includePartNumber = false;
          partNumbersSkipped++;
        }
      }
    }

    const identifiers = [
      { identifier_type: "SKU" as const, identifier_value: p.sku, is_primary: true },
      ...(includePartNumber && p.partNumber
        ? [{ identifier_type: "PART_NUMBER" as const, identifier_value: p.partNumber, is_primary: false }]
        : []),
    ];
    const attributeValues = Object.entries(p.attributes).map(([name, value]) => ({
      attribute_id: attributeMap.get(name)!,
      value_text: value,
    }));

    await prisma.products.create({
      data: {
        name: p.name,
        slug: `${slugify(p.name).slice(0, 300)}-r${p.sourceRow}`.slice(0, 350),
        category_id: categoryMap.get(p.category)!,
        brand_id: p.brand ? brandMap.get(p.brand) ?? null : null,
        unit_id: unit.id,
        model: p.model ?? null,
        description: p.description,
        short_description: p.description.slice(0, 490),
        status: "ACTIVE",
        product_prices: { create: { price_visibility: "HIDDEN", currency: "VND" } },
        product_inventory: { create: { warehouse_id: warehouse.id, quantity: 0 } },
        product_identifiers: { create: identifiers },
        ...(attributeValues.length ? { product_attribute_values: { create: attributeValues } } : {}),
      },
    });
    imported++;
  }

  console.log("\nIMPORT HOÀN TẤT");
  console.log(`Đã nhập mới: ${imported}`);
  console.log(`Đã bỏ qua SKU đã tồn tại: ${skippedExisting}`);
  console.log(`Part Number trùng/đã tồn tại nên không gắn: ${partNumbersSkipped}`);
  console.log("Tất cả sản phẩm mới: ACTIVE, tồn kho 0, giá HIDDEN.");
}

main()
  .catch(error => {
    console.error("Import failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
