import "dotenv/config";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const prisma = new PrismaClient();
const args = process.argv.slice(2);
const filePath = resolve(args.find(value => !value.startsWith("--")) ?? "TECH_DEVICE_BOT_Catalog_chuan_hoa_thiet_ke_day_du.xlsx");
const commit = args.includes("--commit");

type Row = Record<string, string>;
type Product = {
  productId: string; sourceRowId: number; name: string; originalName: string;
  category: string; family: string; brand?: string; brandSource?: string; manufacturer?: string;
  model?: string; partNumber?: string; internalSku?: string; shortDescription?: string;
  condition: string; warrantyMonths?: number; warrantyText?: string; stock: number;
  price?: number; currency: string; priceVisibility: "PUBLIC" | "HIDDEN" | "ON_REQUEST";
  businessStatus: string; confidence?: string; normalizationStatus?: string;
  reviewRequired?: string; reviewNote?: string;
};

const normalize = (value: string) => value.normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const slugify = (value: string) => normalize(value).replace(/\s+/g, "-").slice(0, 250) || "san-pham";
const clean = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
const num = (value: string) => {
  if (!value) return undefined;
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
};


const knownBrands = [
  "Western Digital", "WatchGuard", "Fuji Xerox", "Cool Storm", "SK hynix",
  "HPE", "Dell", "Lenovo", "ASUS", "Acer", "MSI", "IBM", "EMC", "NetApp",
  "Cisco", "APC", "D-Link", "Fujitsu", "Samsung", "Seagate", "Hiksemi",
  "Lexar", "Kingston", "Crucial", "Micron", "Broadcom", "Leadtek", "NVIDIA",
  "Intel", "AMD", "Microsoft", "Autodesk", "Adobe", "Corel", "SketchUp",
  "VMware", "Veeam", "V-Color", "Apacer", "Toshiba", "Kioxia", "SanDisk",
  "Transcend", "HP", "Hynix", "WD"
].sort((a, b) => b.length - a.length);

function findBrandAtStart(text: string): string | undefined {
  const normalized = normalize(text);
  for (const brand of knownBrands) {
    const token = normalize(brand);
    if (normalized === token || normalized.startsWith(token + " ")) {
      if (brand === "HP" && normalized.startsWith("hpe ")) continue;
      if (brand === "Hynix") return "SK hynix";
      if (brand === "WD") return "Western Digital";
      return brand;
    }
  }
  return undefined;
}

function detectBrandCandidate(name: string, family: string): { brand?: string; source?: string } {
  const normalizedName = normalize(name);
  const explicit = name.match(/(?:nh[aà]\s*sx|nh[aã]n hi[eệ]u|h[aã]ng sx|hi[eệ]u|manufacturer|brand)\s*[:：]?\s*(.{1,100})/i)?.[1];
  if (explicit) {
    const brand = findBrandAtStart(explicit);
    if (brand) return { brand, source: "EXPLICIT_MANUFACTURER_LABEL" };
  }

  const direct = findBrandAtStart(name);
  if (direct) return { brand: direct, source: "PRODUCT_NAME_PREFIX" };

  const prefixes = [
    "o dia cung gan trong", "o dia cung", "o cung gan trong", "o cung",
    "bo nho trong", "bo nho may tinh", "thanh ram", "ram",
    "card man hinh", "card do hoa", "card hba", "card mang", "card",
    "bo nguon", "bo luu dien", "ups", "may chu", "may tinh xach tay",
    "may tinh de ban", "may tram", "laptop", "notebook",
    "thiet bi chuyen mach", "thiet bi tuong lua", "switch", "may in", "man hinh", "tan nhiet",
    "bo vi xu ly", "cpu"
  ];
  for (const prefix of prefixes.sort((a, b) => b.length - a.length)) {
    if (normalizedName.startsWith(prefix + " ")) {
      const remainder = normalizedName.slice(prefix.length).trim();
      const brand = findBrandAtStart(remainder);
      if (brand) return { brand, source: "PRODUCT_TYPE_PREFIX" };
    }
  }

  const normalizedFamily = normalize(family);
  if (/\bcpu\b|bo vi xu ly|processor/.test(normalizedFamily)) {
    const cpuBrand = findBrandAtStart(name);
    if (cpuBrand && ["Intel", "AMD"].includes(cpuBrand)) return { brand: cpuBrand, source: "CPU_VENDOR_PREFIX" };
  }

  if (/phan mem|license|software/.test(normalizedFamily)) {
    if (/windows|sql server|microsoft office|\boffice\b/i.test(name)) return { brand: "Microsoft", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/autocad|revit|inventor|3ds max/i.test(name)) return { brand: "Autodesk", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/photoshop|acrobat|creative cloud/i.test(name)) return { brand: "Adobe", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/vmware/i.test(name)) return { brand: "VMware", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/veeam/i.test(name)) return { brand: "Veeam", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/coreldraw/i.test(name)) return { brand: "Corel", source: "SOFTWARE_PUBLISHER_RULE" };
    if (/sketchup/i.test(name)) return { brand: "SketchUp", source: "SOFTWARE_PUBLISHER_RULE" };
  }
  return {};
}

function readSheet(sheet: ExcelJS.Worksheet): Row[] {
  const headers = new Map<number, string>();
  sheet.getRow(1).eachCell((cell, col) => headers.set(col, normalize(clean(cell.text || cell.value))));
  const result: Row[] = [];
  for (let rowNo = 2; rowNo <= sheet.rowCount; rowNo++) {
    const row = sheet.getRow(rowNo);
    const item: Row = {};
    for (const [col, header] of headers) {
      if (!header) continue;
      const value = clean(row.getCell(col).text || row.getCell(col).value);
      if (value) item[header] = value;
    }
    if (Object.keys(item).length) result.push(item);
  }
  return result;
}
function get(row: Row, ...names: string[]) {
  for (const name of names) {
    const value = row[normalize(name)];
    if (value) return value;
  }
  return "";
}

function parseProducts(rows: Row[]): Product[] {
  const products: Product[] = [];
  const ids = new Set<string>();
  for (const row of rows) {
    const productId = get(row, "product_id");
    const sourceRowId = Number(get(row, "source_row_id"));
    const name = get(row, "product_name_display");
    if (!productId || !name || !sourceRowId) continue;
    if (ids.has(productId)) throw new Error(`Trùng product_id: ${productId}`);
    ids.add(productId);

    const visibilityRaw = get(row, "price_visibility").toUpperCase();
    const priceVisibility = (["PUBLIC", "HIDDEN", "ON_REQUEST"].includes(visibilityRaw)
      ? visibilityRaw : "ON_REQUEST") as Product["priceVisibility"];
    const stock = num(get(row, "stock_quantity")) ?? 0;
    if (!Number.isInteger(stock) || stock < 0) throw new Error(`Tồn kho không hợp lệ: ${productId}`);
    const family = get(row, "product_family") || "Sản phẩm khác";
    const brandCandidate = detectBrandCandidate(get(row, "product_name_original") || name, family);
    products.push({
      productId, sourceRowId, name: name.slice(0, 300),
      originalName: get(row, "product_name_original") || name,
      category: get(row, "category_l1") || "Sản phẩm khác",
      family,
      brand: get(row, "brand") || get(row, "manufacturer") || brandCandidate.brand,
      brandSource: get(row, "brand") || get(row, "manufacturer") ? "WORKBOOK_FIELD" : brandCandidate.source,
      manufacturer: get(row, "manufacturer") || undefined,
      model: get(row, "model") || undefined,
      partNumber: get(row, "part_number_primary") || undefined,
      internalSku: get(row, "sku_internal") || undefined,
      shortDescription: get(row, "short_description") || undefined,
      condition: get(row, "condition") || "Mới 100%",
      warrantyMonths: num(get(row, "warranty_months")),
      warrantyText: get(row, "warranty_text") || undefined,
      stock, price: priceVisibility === "PUBLIC" ? num(get(row, "price_amount")) : undefined,
      currency: get(row, "price_currency") || "VND",
      priceVisibility, businessStatus: get(row, "business_status") || "ACTIVE",
      confidence: get(row, "source_confidence") || undefined,
      normalizationStatus: get(row, "normalization_status") || undefined,
      reviewRequired: get(row, "review_required") || undefined,
      reviewNote: get(row, "review_note") || undefined
    });
  }
  if (!products.length) throw new Error("Không có sản phẩm hợp lệ trong SAN_PHAM_CHUAN.");
  return products;
}

function toProductStatus(value: string): "DRAFT" | "ACTIVE" | "INACTIVE" | "DISCONTINUED" {
  const status = value.toUpperCase();
  if (status === "DRAFT" || status === "INACTIVE" || status === "DISCONTINUED") return status;
  return "ACTIVE";
}
function toIdentifierType(value: string): "SKU" | "PART_NUMBER" | "MPN" | "EAN" | "UPC" | "OTHER" {
  const type = normalize(value);
  if (["sku", "ma noi bo"].includes(type)) return "SKU";
  if (["part number", "p n", "pn", "dpn"].includes(type)) return "PART_NUMBER";
  if (["mpn", "manufacturer part number"].includes(type)) return "MPN";
  if (type === "ean") return "EAN";
  if (type === "upc") return "UPC";
  return "OTHER";
}

async function main() {
  if (!existsSync(filePath)) throw new Error(`Không tìm thấy file: ${filePath}`);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const productsSheet = workbook.getWorksheet("SAN_PHAM_CHUAN");
  const attributesSheet = workbook.getWorksheet("THUOC_TINH_SP");
  const identifiersSheet = workbook.getWorksheet("MA_DINH_DANH");
  const keywordsSheet = workbook.getWorksheet("TU_KHOA_TIM_KIEM");
  const sourceSheet = workbook.getWorksheet("NGUON_GOC");
  if (!productsSheet || !attributesSheet || !identifiersSheet || !keywordsSheet || !sourceSheet) {
    throw new Error("Workbook thiếu sheet bắt buộc: SAN_PHAM_CHUAN, THUOC_TINH_SP, MA_DINH_DANH, TU_KHOA_TIM_KIEM hoặc NGUON_GOC.");
  }

  const products = parseProducts(readSheet(productsSheet));
  const productMap = new Map(products.map(product => [product.productId, product]));
  const attributeRows = readSheet(attributesSheet).filter(row => productMap.has(get(row, "product_id")));
  const identifierRows = readSheet(identifiersSheet).filter(row => productMap.has(get(row, "product_id")));
  const keywordRows = readSheet(keywordsSheet).filter(row => productMap.has(get(row, "product_id")));
  const sourceRows = readSheet(sourceSheet);
  const sourceByRowId = new Map(sourceRows.map(row => [Number(get(row, "source_row_id")), row]));

  const attributeGroups = new Map<string, { productId: string; code: string; name: string; values: string[]; metadata: any[] }>();
  for (const row of attributeRows) {
    const productId = get(row, "product_id");
    const code = get(row, "attribute_code") || slugify(get(row, "attribute_name")).replace(/-/g, "_");
    const name = get(row, "attribute_name") || code;
    const value = get(row, "attribute_value");
    if (!value) continue;
    const key = productId + "::" + code;
    const group = attributeGroups.get(key) ?? { productId, code, name, values: [], metadata: [] };
    if (!group.values.includes(value)) group.values.push(value);
    group.metadata.push({
      unit: get(row, "unit") || null,
      source_text: get(row, "source_text") || null,
      extraction_method: get(row, "extraction_method") || null,
      confidence: get(row, "confidence") || null,
      verification_status: get(row, "verification_status") || "NEEDS_REVIEW",
      review_note: get(row, "review_note") || null
    });
    attributeGroups.set(key, group);
  }

  const reviewCount = products.filter(p => p.reviewRequired && !["NO", "FALSE", "0"].includes(p.reviewRequired.toUpperCase())).length;
  console.log("===== KIỂM TRA CATALOG =====");
  console.log(`File: ${filePath}`);
  console.log(`Sản phẩm: ${products.length}`);
  console.log(`Thuộc tính nguồn: ${attributeRows.length}; nhóm thuộc tính sau gộp: ${attributeGroups.size}`);
  console.log(`Mã định danh: ${identifierRows.filter(r => get(r, "identifier_value")).length}`);
  console.log(`Từ khóa tìm kiếm: ${keywordRows.filter(r => get(r, "keyword")).length}`);
  console.log(`Mã ứng viên chưa phân loại: ${sourceRows.filter(r => get(r, "identifier_candidate")).length}`);
  console.log(`Sản phẩm có cờ rà soát: ${reviewCount}`);
  console.log("DRY RUN: chưa ghi dữ liệu vào MariaDB.");
  if (!commit) {
    console.log("Sao lưu database và kiểm tra báo cáo trước khi chạy lại với --commit.");
    return;
  }

  const warehouse = await prisma.warehouses.findFirst({ where: { is_active: true }, orderBy: { id: "asc" } });
  if (!warehouse) throw new Error("Không có kho đang hoạt động; dừng import để không bỏ sót tồn kho.");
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
  for (const name of [...new Set(products.flatMap(p => [p.brand, p.manufacturer]).filter((v): v is string => Boolean(v)))]) {
    let brand = await prisma.brands.findFirst({ where: { name } });
    if (!brand) brand = await prisma.brands.create({ data: { name, slug: `${slugify(name).slice(0, 160)}-catalog`, is_active: true } });
    brandMap.set(name, brand.id);
  }

  const definitions = new Map<string, { name: string; filterable: boolean }>();
  for (const group of attributeGroups.values()) definitions.set(`catalog_${slugify(group.code).replace(/-/g, "_")}`, { name: group.name, filterable: true });
  for (const [code, name, filterable] of [
    ["catalog_condition", "Tình trạng", false],
    ["catalog_warranty", "Bảo hành", true],
    ["catalog_product_family", "Họ sản phẩm", false],
    ["catalog_normalization_status", "Trạng thái chuẩn hóa", false],
    ["catalog_review_required", "Cần rà soát", false],
    ["catalog_source_confidence", "Độ tin cậy nguồn", false],
    ["catalog_review_note", "Ghi chú rà soát nội bộ", false],
    ["catalog_search_keywords", "Từ khóa tìm kiếm", false],
    ["catalog_candidate_identifier", "Mã định danh ứng viên", false],
    ["catalog_source_review_flags", "Cờ rà soát nguồn", false],
    ["catalog_source_decision_note", "Ghi chú quyết định nguồn", false],
    ["catalog_display_interpretation", "Diễn giải tên hiển thị", false],
    ["catalog_brand_detection_source", "Nguồn nhận diện thương hiệu", false]
  ] as Array<[string, string, boolean]>) definitions.set(code, { name, filterable });

  const attributeIds = new Map<string, bigint>();
  for (const [code, definition] of definitions) {
    const attr = await prisma.product_attributes.upsert({
      where: { code },
      update: { name: definition.name, data_type: "TEXT", is_active: true, is_filterable: definition.filterable },
      create: { code, name: definition.name, data_type: "TEXT", is_active: true, is_filterable: definition.filterable }
    });
    attributeIds.set(code, attr.id);
  }

  const identifiersByProduct = new Map<string, Array<{ type: ReturnType<typeof toIdentifierType>; value: string; primary: boolean }>>();
  for (const product of products) {
    const values: Array<{ type: ReturnType<typeof toIdentifierType>; value: string; primary: boolean }> = [
      { type: "SKU", value: product.internalSku || product.productId, primary: true }
    ];
    if (product.partNumber) values.push({ type: "PART_NUMBER", value: product.partNumber, primary: false });
    const source = sourceByRowId.get(product.sourceRowId);
    const candidate = source ? get(source, "identifier_candidate") : "";
    if (candidate) values.push({ type: "OTHER", value: candidate, primary: false });
    identifiersByProduct.set(product.productId, values);
  }
  for (const row of identifierRows) {
    const productId = get(row, "product_id");
    const value = get(row, "identifier_value");
    if (!value) continue;
    const list = identifiersByProduct.get(productId)!;
    const type = toIdentifierType(get(row, "identifier_type"));
    if (!list.some(item => item.type === type && item.value === value)) {
      list.push({ type, value, primary: ["TRUE", "1", "YES"].includes(get(row, "is_primary").toUpperCase()) });
    }
  }

  let created = 0, updated = 0, identifierConflicts = 0, failures = 0;
  for (const product of products) {
    try {
      const categoryId = categoryMap.get(product.category)!;
      const brandName = product.brand || product.manufacturer;
      const brandId = brandName ? brandMap.get(brandName) ?? null : null;
      const sku = product.internalSku || product.productId;
      const byCatalogSku = await prisma.product_identifiers.findFirst({
        where: { identifier_type: "SKU", identifier_value: sku }, select: { product_id: true }
      });
      const byLegacySku = await prisma.product_identifiers.findFirst({
        where: { identifier_type: "SKU", identifier_value: `NLS-${String(product.sourceRowId).padStart(4, "0")}` },
        select: { product_id: true }
      });
      const existingId = byCatalogSku?.product_id ?? byLegacySku?.product_id ?? null;

      await prisma.$transaction(async tx => {
        const item = existingId
          ? await tx.products.update({
              where: { id: existingId },
              data: {
                name: product.name, category_id: categoryId,
                ...(brandId ? { brand_id: brandId } : {}),
                ...(product.model ? { model: product.model } : {}),
                description: product.originalName,
                short_description: (product.shortDescription || product.name).slice(0, 490),
                updated_at: new Date()
              }
            })
          : await tx.products.create({
              data: {
                name: product.name,
                slug: `${slugify(product.name).slice(0, 260)}-${product.sourceRowId}`.slice(0, 350),
                category_id: categoryId, brand_id: brandId, unit_id: unit.id,
                model: product.model ?? null, description: product.originalName,
                short_description: (product.shortDescription || product.name).slice(0, 490),
                status: toProductStatus(product.businessStatus),
                product_prices: { create: {
                  price_visibility: product.priceVisibility,
                  ...(product.priceVisibility === "PUBLIC" && product.price !== undefined ? { price: product.price } : {}),
                  currency: product.currency
                } },
                product_inventory: { create: { warehouse_id: warehouse.id, quantity: product.stock } }
              }
            });

        const pairs: Array<{ code: string; value: string; metadata?: any }> = [];
        for (const group of attributeGroups.values()) {
          if (group.productId === product.productId) pairs.push({
            code: `catalog_${slugify(group.code).replace(/-/g, "_")}`,
            value: group.values.join("; "), metadata: group.metadata
          });
        }
        pairs.push(
          { code: "catalog_condition", value: product.condition },
          { code: "catalog_product_family", value: product.family }
        );
        if (product.brandSource) pairs.push({ code: "catalog_brand_detection_source", value: product.brandSource });
        if (product.warrantyText || product.warrantyMonths !== undefined) {
          pairs.push({ code: "catalog_warranty", value: product.warrantyText || `${product.warrantyMonths} tháng` });
        }
        if (product.normalizationStatus) pairs.push({ code: "catalog_normalization_status", value: product.normalizationStatus });
        if (product.reviewRequired) pairs.push({ code: "catalog_review_required", value: product.reviewRequired });
        if (product.confidence) pairs.push({ code: "catalog_source_confidence", value: product.confidence });
        if (product.reviewNote) pairs.push({ code: "catalog_review_note", value: product.reviewNote });
        const source = sourceByRowId.get(product.sourceRowId);
        if (source) {
          if (get(source, "review_flags")) pairs.push({ code: "catalog_source_review_flags", value: get(source, "review_flags") });
          if (get(source, "decision_note")) pairs.push({ code: "catalog_source_decision_note", value: get(source, "decision_note") });
          if (get(source, "display_interpretation")) pairs.push({ code: "catalog_display_interpretation", value: get(source, "display_interpretation") });
          if (get(source, "identifier_candidate")) pairs.push({ code: "catalog_candidate_identifier", value: get(source, "identifier_candidate") });
        }
        const keywords = keywordRows.filter(row => get(row, "product_id") === product.productId).map(row => get(row, "keyword")).filter(Boolean);
        if (keywords.length) pairs.push({ code: "catalog_search_keywords", value: [...new Set(keywords)].join("; ") });

        for (const pair of pairs) {
          const attributeId = attributeIds.get(pair.code)!;
          await tx.category_attributes.upsert({
            where: { category_id_attribute_id: { category_id: categoryId, attribute_id: attributeId } },
            update: {}, create: { category_id: categoryId, attribute_id: attributeId, is_required: false }
          });
          await tx.product_attribute_values.upsert({
            where: { product_id_attribute_id: { product_id: item.id, attribute_id: attributeId } },
            update: { value_text: pair.value, value_number: null, value_boolean: null, value_json: pair.metadata ? JSON.stringify(pair.metadata) : null },
            create: { product_id: item.id, attribute_id: attributeId, value_text: pair.value, value_json: pair.metadata ? JSON.stringify(pair.metadata) : null }
          });
        }

        // Existing price and stock are never overwritten by catalog synchronization.
        const oldPrice = await tx.product_prices.findUnique({ where: { product_id: item.id } });
        if (!oldPrice) await tx.product_prices.create({
          data: {
            product_id: item.id, price_visibility: product.priceVisibility,
            ...(product.priceVisibility === "PUBLIC" && product.price !== undefined ? { price: product.price } : {}),
            currency: product.currency
          }
        });
        const oldStock = await tx.product_inventory.findUnique({
          where: { product_id_warehouse_id: { product_id: item.id, warehouse_id: warehouse.id } }
        });
        if (!oldStock) await tx.product_inventory.create({
          data: { product_id: item.id, warehouse_id: warehouse.id, quantity: product.stock }
        });

        for (const identifier of identifiersByProduct.get(product.productId) ?? []) {
          const owner = await tx.product_identifiers.findFirst({
            where: { identifier_type: identifier.type as any, identifier_value: identifier.value }
          });
          if (!owner) await tx.product_identifiers.create({
            data: { product_id: item.id, identifier_type: identifier.type as any, identifier_value: identifier.value.slice(0, 200), is_primary: identifier.primary }
          });
          else if (owner.product_id !== item.id) identifierConflicts++;
        }
      }, { maxWait: 10000, timeout: 30000 });

      if (existingId) updated++; else created++;
    } catch (error) {
      failures++;
      console.error(`Lỗi ${product.productId} / STT ${product.sourceRowId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log("\n===== KẾT QUẢ IMPORT =====");
  console.log(`Tạo mới: ${created}`);
  console.log(`Cập nhật theo SKU ổn định: ${updated}`);
  console.log(`Xung đột mã định danh (không gộp sản phẩm): ${identifierConflicts}`);
  console.log(`Sản phẩm lỗi: ${failures}`);
  console.log("Không xóa sản phẩm; không ghi đè giá và tồn kho hiện có.");
  if (failures) process.exitCode = 2;
}

main().catch(error => {
  console.error("Catalog import failed:", error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
