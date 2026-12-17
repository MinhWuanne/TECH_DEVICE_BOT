import "dotenv/config";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const prisma = new PrismaClient();

const args = process.argv.slice(2);
const fileArgument = args.find(argument => !argument.startsWith("--"));
const filePath = resolve(fileArgument ?? "Book1.xlsx");
const commit = args.includes("--commit");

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

type ImportFailure = {
  row: number;
  sku: string;
  name: string;
  error: string;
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
  "Western Digital", "WatchGuard", "Fuji Xerox", "Cool Storm",
  "Dell", "HPE", "HP", "Lenovo", "ASUS", "Acer", "MSI", "IBM", "EMC",
  "NetApp", "Cisco", "APC", "D-Link", "Fujitsu", "Samsung", "Seagate",
  "Hiksemi", "Lexar", "Kingston", "Crucial", "Micron", "SK hynix", "Hynix",
  "Broadcom", "Leadtek", "Star", "NVIDIA", "Intel", "AMD", "Microsoft",
  "Autodesk", "Adobe", "Corel", "SketchUp", "VMware", "Veeam",
];

function slugify(value: string): string {
  return value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 280) || "item";
}

function normalizeKey(value: string): string {
  return value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim()
    .toLocaleLowerCase("vi");
}

function detectCategory(text: string): string {
  for (const [name, pattern] of categoryRules) {
    if (pattern.test(text)) return name;
  }
  return "Thiết bị khác";
}

function detectBrand(text: string): string | undefined {
  const label = text.match(
    /(?:nhà\s*sx|nhà\s*sản\s*xuất|hãng|nhãn hiệu|hiệu)\s*:\s*([A-Za-z][A-Za-z0-9 .&_-]{1,35})/i,
  );

  if (label) {
    const value = label[1].trim().split(/[,(;]/)[0].trim();
    const known = knownBrands.find(brand =>
      value.toLowerCase().startsWith(brand.toLowerCase()),
    );
    if (known) return known === "Hynix" ? "SK hynix" : known;
    if (value.length >= 2 && value.length <= 35) return value;
  }

  const found = knownBrands.find(brand => {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "i").test(text);
  });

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
    if (/[A-Z]/i.test(match[1]) && /\d/.test(match[1])) {
      return match[1].slice(0, 200);
    }
  }

  return undefined;
}

function detectModel(text: string): string | undefined {
  const match = text.match(/\bmodel\s*[:：]\s*([^,;()]{2,80})/i);
  return match?.[1].trim().slice(0, 200);
}

/**
 * Tách thông số thành thuộc tính có cấu trúc để có thể lọc theo danh mục.
 * Chỉ lưu giá trị nhận diện được từ mô tả, không tự suy đoán thông số còn thiếu.
 */
function detectAttributes(text: string, category: string): Record<string, string> {
  const result: Record<string, string> = {};

  const capacities = [...new Set(
    [...text.matchAll(/(?<![A-Za-z0-9])(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)(?![A-Za-z])/gi)]
      .map(match => `${match[1].replace(",", ".")}${match[2].toUpperCase()}`),
  )];

  const capacityCategories = [
    "Lưu trữ", "RAM", "Card đồ họa", "Máy chủ", "Máy tính", "Thiết bị khác",
  ];
  if (capacities.length && capacityCategories.includes(category)) {
    result["Dung lượng / bộ nhớ"] = capacities.slice(0, 8).join("; ");
  }

  const interfaces: string[] = [];
  const interfaceRules: Array<[string, RegExp]> = [
    ["NVMe", /\bNVMe\b/i],
    ["SAS", /\bSAS\b/i],
    ["SATA", /\bSATA\b/i],
    ["PCIe", /\bPCIe\s*[0-9.]*/i],
    ["SFP+", /\bSFP\+?\b/i],
    ["RJ45", /\bRJ45\b/i],
    ["Fibre Channel", /Fibre Channel|Fiber Channel/i],
    ["USB", /\bUSB(?:\s*[23](?:\.\d)?)?\b/i],
    ["M.2", /\bM\.2\b/i],
  ];
  for (const [name, pattern] of interfaceRules) {
    if (pattern.test(text)) interfaces.push(name);
  }
  if (interfaces.length) result["Giao tiếp / kết nối"] = [...new Set(interfaces)].join(", ");

  const formFactors = [
    ["2.5 inch", /2\.5\s*(?:inch|")/i],
    ["3.5 inch", /3\.5\s*(?:inch|")/i],
    ["M.2 2280", /\bM\.2\s*2280\b/i],
    ["M.2 2242", /\bM\.2\s*2242\b/i],
    ["SFF", /\bSFF\b/i],
    ["LFF", /\bLFF\b/i],
    ["U.2", /\bU\.2\b/i],
  ].filter(([, pattern]) => (pattern as RegExp).test(text))
    .map(([name]) => name as string);
  if (formFactors.length) result["Kích thước / chuẩn"] = [...new Set(formFactors)].join(", ");

  const memory = text.match(/\b(DDR[345])\b/i);
  if (memory) result["Chuẩn bộ nhớ"] = memory[1].toUpperCase();

  const speed = text.match(/\b(\d+(?:[.,]\d+)?)\s*(MHz|MT\/s|GT\/s|Gbps|Gb\/s|GHz)\b/i);
  if (speed) result["Tốc độ"] = `${speed[1].replace(",", ".")} ${speed[2]}`;

  const cores = text.match(/\b(\d+)\s*[- ]?core\b|\b(\d+)\s*cores\b/i);
  if (cores) result["Số lõi"] = cores[1] ?? cores[2];

  const socket = text.match(/\b(LGA\s*\d{3,5}|Socket\s*[A-Z0-9-]{2,12}|SP[345])\b/i);
  if (socket) result["Socket"] = socket[1].replace(/\s+/g, " ").trim().toUpperCase();

  const ethernet = text.match(/\b(10|25|40|50|100|200|400)\s*GbE\b/i);
  if (ethernet) result["Tốc độ mạng"] = `${ethernet[1]}GbE`;
  else if (/\b1\s*GbE\b|\bGigabit Ethernet\b/i.test(text)) {
    result["Tốc độ mạng"] = "1GbE";
  }

  const rack = text.match(/\b(1U|2U|4U|5U|6U)\b/i);
  if (rack && ["Máy chủ", "Linh kiện & phụ kiện", "Thiết bị khác"].includes(category)) {
    result["Chuẩn rack"] = rack[1].toUpperCase();
  }

  const ecc = text.match(/\b(ECC|Non-ECC|Registered|Unbuffered|RDIMM|UDIMM)\b/i);
  if (ecc && category === "RAM") result["Loại bộ nhớ"] = ecc[1].toUpperCase();

  return result;
}

function parseProducts(rows: Array<{ row: number; description: string }>) {
  const products: ParsedProduct[] = [];
  const seenDescriptions = new Map<string, number>();
  const duplicateRows: Array<{ row: number; duplicateOf: number }> = [];

  for (const item of rows) {
    const description = item.description
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!description) continue;

    const key = normalizeKey(description);
    const previous = seenDescriptions.get(key);
    if (previous) {
      duplicateRows.push({ row: item.row, duplicateOf: previous });
      continue;
    }

    seenDescriptions.set(key, item.row);
    const category = detectCategory(description);

    products.push({
      sourceRow: item.row,
      name: description.slice(0, 300),
      description,
      category,
      brand: detectBrand(description),
      model: detectModel(description),
      partNumber: detectPartNumber(description),
      sku: `NLS-${String(item.row).padStart(4, "0")}`,
      attributes: detectAttributes(description, category),
    });
  }

  return { products, duplicateRows };
}

async function getUniqueCategorySlug(name: string): Promise<string> {
  const base = `${slugify(name).slice(0, 165)}-import`;
  let candidate = base;
  let suffix = 1;

  while (await prisma.categories.findUnique({ where: { slug: candidate }, select: { id: true } })) {
    candidate = `${base.slice(0, 175)}-${suffix++}`.slice(0, 180);
  }
  return candidate;
}

async function getUniqueBrandSlug(name: string): Promise<string> {
  const base = `${slugify(name).slice(0, 165)}-import`;
  let candidate = base;
  let suffix = 1;

  while (await prisma.brands.findUnique({ where: { slug: candidate }, select: { id: true } })) {
    candidate = `${base.slice(0, 175)}-${suffix++}`.slice(0, 180);
  }
  return candidate;
}

async function main() {
  if (!existsSync(filePath)) {
    throw new Error(`Không tìm thấy file Excel: ${filePath}`);
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("File Excel không có worksheet.");

  const rows: Array<{ row: number; description: string }> = [];
  for (let row = 2; row <= sheet.rowCount; row++) {
    const cell = sheet.getRow(row).getCell(2);
    const raw = cell.text || String(cell.value ?? "");
    if (raw.trim()) rows.push({ row, description: raw });
  }

  const { products, duplicateRows } = parseProducts(rows);
  const categoryCounts = new Map<string, number>();
  for (const product of products) {
    categoryCounts.set(product.category, (categoryCounts.get(product.category) ?? 0) + 1);
  }

  const brandCount = products.filter(product => product.brand).length;
  const partNumberCount = products.filter(product => product.partNumber).length;
  const attributeCount = products.filter(product => Object.keys(product.attributes).length > 0).length;
  const attributeValueCount = products.reduce(
    (sum, product) => sum + Object.keys(product.attributes).length,
    0,
  );

  console.log(`File: ${filePath}`);
  console.log(`Số dòng sản phẩm hợp lệ: ${products.length + duplicateRows.length}`);
  console.log(`Số sản phẩm duy nhất: ${products.length}`);
  console.log(`Dòng trùng hoàn toàn bỏ qua: ${duplicateRows.length}`);
  console.log("Phân loại:", Object.fromEntries(categoryCounts));
  console.log(`Có Part Number: ${partNumberCount}/${products.length}`);
  console.log(`Có thương hiệu nhận diện: ${brandCount}/${products.length}`);
  console.log(`Có thuộc tính kỹ thuật: ${attributeCount}/${products.length}`);
  console.log(`Tổng số giá trị thuộc tính được tách: ${attributeValueCount}`);
  if (duplicateRows.length) console.log("Dòng mô tả trùng:", duplicateRows);

  if (!commit) {
    console.log("\nDRY RUN: Chưa ghi dữ liệu vào database.");
    console.log("Nếu báo cáo phù hợp, chạy lại với tham số --commit để nhập.");
    return;
  }

  // Xác nhận kho và đơn vị trước khi tạo dữ liệu.
  const warehouse = await prisma.warehouses.findFirst({
    where: { is_active: true },
    orderBy: { id: "asc" },
  });
  if (!warehouse) {
    throw new Error("Chưa có kho hoạt động. Hãy khởi động Backend một lần để bootstrap kho mặc định.");
  }

  let unit = await prisma.units.findFirst({ where: { name: "Sản phẩm" } });
  if (!unit) {
    unit = await prisma.units.create({ data: { name: "Sản phẩm", symbol: "sp" } });
  }

  // Tạo hoặc tái sử dụng danh mục.
  const categoryMap = new Map<string, bigint>();
  for (const name of categoryCounts.keys()) {
    let category = await prisma.categories.findFirst({ where: { name } });
    if (!category) {
      category = await prisma.categories.create({
        data: {
          name,
          slug: await getUniqueCategorySlug(name),
          is_active: true,
          sort_order: 200,
        },
      });
    }
    categoryMap.set(name, category.id);
  }

  // Tạo hoặc tái sử dụng thương hiệu.
  const brandMap = new Map<string, bigint>();
  const brandNames = [...new Set(
    products.map(product => product.brand).filter((value): value is string => Boolean(value)),
  )];

  for (const name of brandNames) {
    let brand = await prisma.brands.findFirst({ where: { name } });
    if (!brand) {
      brand = await prisma.brands.create({
        data: {
          name,
          slug: await getUniqueBrandSlug(name),
          is_active: true,
        },
      });
    }
    brandMap.set(name, brand.id);
  }

  // Khai báo thuộc tính dùng chung, sau đó liên kết với các danh mục có sử dụng.
  const attributeNames = [...new Set(products.flatMap(product => Object.keys(product.attributes)))];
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

  const categoryAttributePairs = new Set<string>();
  for (const product of products) {
    const categoryId = categoryMap.get(product.category);
    if (!categoryId) continue;

    for (const attributeName of Object.keys(product.attributes)) {
      const attributeId = attributeMap.get(attributeName);
      if (!attributeId) continue;

      const pairKey = `${categoryId.toString()}:${attributeId.toString()}`;
      if (categoryAttributePairs.has(pairKey)) continue;
      categoryAttributePairs.add(pairKey);

      await prisma.category_attributes.upsert({
        where: {
          category_id_attribute_id: {
            category_id: categoryId,
            attribute_id: attributeId,
          },
        },
        update: {},
        create: {
          category_id: categoryId,
          attribute_id: attributeId,
          is_required: false,
        },
      });
    }
  }

  // Tải các định danh và tên đã tồn tại để tránh tạo sản phẩm trùng.
  const existingIdentifiers = await prisma.product_identifiers.findMany({
    select: { identifier_type: true, identifier_value: true },
  });

  const existingSkus = new Set(
    existingIdentifiers
      .filter(item => item.identifier_type === "SKU")
      .map(item => item.identifier_value.toUpperCase().trim()),
  );
  const existingPartNumbers = new Set(
    existingIdentifiers
      .filter(item => item.identifier_type === "PART_NUMBER")
      .map(item => item.identifier_value.toUpperCase().trim()),
  );

  const existingNames = await prisma.products.findMany({
    where: { deleted_at: null, name: { in: products.map(product => product.name) } },
    select: { name: true },
  });
  const existingNameKeys = new Set(existingNames.map(item => normalizeKey(item.name)));

  // Phát hiện Part Number bị lặp trong chính file Excel.
  const partNumberFirstRow = new Map<string, number>();
  const duplicatePartNumberRows = new Map<number, number>();
  for (const product of products) {
    if (!product.partNumber) continue;
    const key = product.partNumber.toUpperCase().trim();
    const firstRow = partNumberFirstRow.get(key);
    if (firstRow) duplicatePartNumberRows.set(product.sourceRow, firstRow);
    else partNumberFirstRow.set(key, product.sourceRow);
  }

  let imported = 0;
  let skippedExisting = 0;
  let skippedDuplicatePartNumber = 0;
  let skippedDuplicateName = 0;
  const failures: ImportFailure[] = [];

  for (const product of products) {
    const skuKey = product.sku.toUpperCase().trim();
    const partNumberKey = product.partNumber?.toUpperCase().trim();
    const duplicatePartNumberOf = duplicatePartNumberRows.get(product.sourceRow);

    if (existingSkus.has(skuKey)) {
      skippedExisting++;
      continue;
    }

    if (existingNameKeys.has(normalizeKey(product.name))) {
      skippedDuplicateName++;
      continue;
    }

    if (duplicatePartNumberOf) {
      skippedDuplicatePartNumber++;
      console.warn(
        `Bỏ qua dòng ${product.sourceRow}: Part Number trùng với dòng ${duplicatePartNumberOf} (${product.partNumber}).`,
      );
      continue;
    }

    if (partNumberKey && existingPartNumbers.has(partNumberKey)) {
      skippedExisting++;
      console.warn(
        `Bỏ qua dòng ${product.sourceRow}: Part Number ${product.partNumber} đã tồn tại trong database.`,
      );
      continue;
    }

    const categoryId = categoryMap.get(product.category);
    if (!categoryId) {
      failures.push({
        row: product.sourceRow,
        sku: product.sku,
        name: product.name,
        error: `Không tìm thấy danh mục ${product.category}`,
      });
      continue;
    }

    const attributeValues = Object.entries(product.attributes)
      .map(([name, value]) => {
        const attributeId = attributeMap.get(name);
        return attributeId ? { attribute_id: attributeId, value_text: value } : null;
      })
      .filter((value): value is { attribute_id: bigint; value_text: string } => value !== null);

    try {
      // Mỗi sản phẩm và các dữ liệu liên quan được ghi trong một transaction riêng.
      // Nếu một sản phẩm lỗi, sản phẩm đó rollback; các sản phẩm khác vẫn tiếp tục.
      await prisma.$transaction(async tx => {
        await tx.products.create({
          data: {
            name: product.name,
            slug: `${slugify(product.name).slice(0, 300)}-r${product.sourceRow}`.slice(0, 350),
            category_id: categoryId,
            brand_id: product.brand ? brandMap.get(product.brand) ?? null : null,
            unit_id: unit.id,
            model: product.model ?? null,
            description: product.description,
            short_description: product.description.slice(0, 490),
            status: "ACTIVE",
            product_prices: {
              create: {
                price_visibility: "HIDDEN",
                currency: "VND",
              },
            },
            product_inventory: {
              create: {
                warehouse_id: warehouse.id,
                quantity: 0,
              },
            },
            product_identifiers: {
              create: [
                {
                  identifier_type: "SKU",
                  identifier_value: product.sku,
                  is_primary: true,
                },
                ...(product.partNumber
                  ? [{
                      identifier_type: "PART_NUMBER" as const,
                      identifier_value: product.partNumber,
                      is_primary: false,
                    }]
                  : []),
              ],
            },
            ...(attributeValues.length
              ? { product_attribute_values: { create: attributeValues } }
              : {}),
          },
        });
      }, { maxWait: 10000, timeout: 30000 });

      imported++;
      existingSkus.add(skuKey);
      if (partNumberKey) existingPartNumbers.add(partNumberKey);
      existingNameKeys.add(normalizeKey(product.name));
    } catch (error) {
      failures.push({
        row: product.sourceRow,
        sku: product.sku,
        name: product.name,
        error: error instanceof Error ? error.message : String(error),
      });
      console.error(`Lỗi dòng ${product.sourceRow} (${product.sku}):`, error);
    }
  }

  console.log("\n========== KẾT QUẢ IMPORT ==========");
  console.log(`Đã nhập mới: ${imported}`);
  console.log(`Bỏ qua do SKU/Part Number đã tồn tại: ${skippedExisting}`);
  console.log(`Bỏ qua do tên sản phẩm đã tồn tại: ${skippedDuplicateName}`);
  console.log(`Bỏ qua do Part Number trùng trong Excel: ${skippedDuplicatePartNumber}`);
  console.log(`Số sản phẩm lỗi: ${failures.length}`);
  console.log("Sản phẩm mới: ACTIVE | Tồn kho: 0 | Giá: HIDDEN");

  if (failures.length) {
    console.log("\nChi tiết lỗi:");
    for (const failure of failures) {
      console.log(
        `- Dòng ${failure.row} | ${failure.sku} | ${failure.name}\n  ${failure.error}`,
      );
    }
    console.log("\nCó thể chạy lại script sau khi xử lý lỗi. Sản phẩm đã nhập sẽ được bỏ qua.");
  }
}

main()
  .catch(error => {
    console.error("Import failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
