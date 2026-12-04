export interface EvalCase {
  id: string;
  task: "product_extraction" | "lead_research" | "agent_tools";
  prompt: string;
  gold?: Record<string, unknown>;
  expected_tool?: string;
  gold_args?: Record<string, unknown>;
}

function productCase(
  id: string,
  prompt: string,
  gold: Record<string, unknown>,
): EvalCase {
  return { id, task: "product_extraction", prompt, gold };
}

function leadCase(
  id: string,
  prompt: string,
  gold: Record<string, unknown>,
): EvalCase {
  return { id, task: "lead_research", prompt, gold };
}

function toolCase(
  id: string,
  prompt: string,
  expected_tool: string,
  gold_args: Record<string, unknown>,
): EvalCase {
  return {
    id,
    task: "agent_tools",
    prompt,
    expected_tool,
    gold_args,
  };
}

const productCases: EvalCase[] = [
  productCase(
    "prod-001",
    'Extract product SKU: PROD-1 price: $12.00 product: "Widget 1"',
    { sku: "PROD-1", name: "Widget 1", price_usd: 12, category: "hardware", in_stock: true },
  ),
  productCase(
    "prod-002",
    "Item PROD-2 — Bolt Kit, USD 8.50, in stock, category: fasteners",
    { sku: "PROD-2", name: "Bolt Kit", price_usd: 8.5, category: "fasteners", in_stock: true },
  ),
  productCase(
    "prod-003",
    `Messy listing:\nSKU=PROD-3\nprice €19.00 (convert to USD 20.50)\nWidget C\nNOT in stock`,
    { sku: "PROD-3", name: "Widget C", price_usd: 20.5, category: "hardware", in_stock: false },
  ),
  productCase(
    "prod-004",
    'JSON-ish: {"sku":"PROD-4","name":"Gasket","price_usd":4.25,"category":"parts","in_stock":true}',
    { sku: "PROD-4", name: "Gasket", price_usd: 4.25, category: "parts", in_stock: true },
  ),
  productCase(
    "prod-005",
    "PROD-5 / Rubber Hose / $33 / hardware / available",
    { sku: "PROD-5", name: "Rubber Hose", price_usd: 33, category: "hardware", in_stock: true },
  ),
  productCase(
    "prod-006",
    "No explicit category line: SKU PROD-6, product: Valve, price $110.99, out of stock",
    { sku: "PROD-6", name: "Valve", price_usd: 110.99, category: "hardware", in_stock: false },
  ),
  productCase(
    "prod-007",
    "Table row | PROD-7 | Clamp | $6.00 | tools | yes |",
    { sku: "PROD-7", name: "Clamp", price_usd: 6, category: "tools", in_stock: true },
  ),
  productCase(
    "prod-008",
    "price: 15.50 USD, sku PROD-8, name \"Tape Roll\"",
    { sku: "PROD-8", name: "Tape Roll", price_usd: 15.5, category: "hardware", in_stock: true },
  ),
  productCase(
    "prod-009",
    "PROD-9 Widget D price $0.99 (clearance) in_stock false category clearance",
    { sku: "PROD-9", name: "Widget D", price_usd: 0.99, category: "clearance", in_stock: false },
  ),
  productCase(
    "prod-010",
    "Multi-currency note: PROD-10, Enamel Pin, list price GBP 5 → use price_usd 6.40, category gifts, in stock",
    { sku: "PROD-10", name: "Enamel Pin", price_usd: 6.4, category: "gifts", in_stock: true },
  ),
  productCase(
    "prod-011",
    "PROD-11 — description only: Steel Bracket $22 — category: structural — stocked",
    { sku: "PROD-11", name: "Steel Bracket", price_usd: 22, category: "structural", in_stock: true },
  ),
  productCase(
    "prod-012",
    "partial: sku PROD-12 name \"Cable\" price $3 category electrical in_stock true",
    { sku: "PROD-12", name: "Cable", price_usd: 3, category: "electrical", in_stock: true },
  ),
  productCase(
    "prod-013",
    "PROD-13 / Washer Set / price $1.25 / fasteners / in_stock: true",
    { sku: "PROD-13", name: "Washer Set", price_usd: 1.25, category: "fasteners", in_stock: true },
  ),
  productCase(
    "prod-014",
    "SKU:PROD-14 Product:\"Filter\" Price:$44 Category:parts Stock:no",
    { sku: "PROD-14", name: "Filter", price_usd: 44, category: "parts", in_stock: false },
  ),
  productCase(
    "prod-015",
    "PROD-15 name Seal Kit $89.00 category hydraulics in_stock true",
    { sku: "PROD-15", name: "Seal Kit", price_usd: 89, category: "hydraulics", in_stock: true },
  ),
];

const leadCases: EvalCase[] = [
  leadCase("lead-001", 'company: "Northwind Traders" domain: northwind.example industry: Retail', {
    company_name: "Northwind Traders",
    domain: "northwind.example",
    industry: "Retail",
    employee_range: "51-200",
    confidence: 0.87,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-002", "Research Contoso LLC — contoso.io — B2B SaaS, ~120 employees", {
    company_name: "Contoso LLC",
    domain: "contoso.io",
    industry: "B2B SaaS",
    employee_range: "51-200",
    confidence: 0.82,
    sources: ["mock_web"],
  }),
  leadCase("lead-003", `Messy notes:\nACME CORP\nwebsite acme.example\nvertical: manufacturing\nheadcount 300-500`, {
    company_name: "ACME CORP",
    domain: "acme.example",
    industry: "manufacturing",
    employee_range: "201-500",
    confidence: 0.75,
    sources: ["mock_catalog"],
  }),
  leadCase(
    "lead-004",
    'company_name: Fabrikam\ndomain fabrikam.test\nindustry: Logistics\nconfidence 0.9',
    {
      company_name: "Fabrikam",
      domain: "fabrikam.test",
      industry: "Logistics",
      employee_range: "51-200",
      confidence: 0.9,
      sources: ["mock_web"],
    },
  ),
  leadCase("lead-005", "Tailspin Toys | tailspin.example | Retail toys | 25 employees", {
    company_name: "Tailspin Toys",
    domain: "tailspin.example",
    industry: "Retail toys",
    employee_range: "11-50",
    confidence: 0.8,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-006", "Unknown industry co: Wide World Importers domain wide-world.example employees 800", {
    company_name: "Wide World Importers",
    domain: "wide-world.example",
    industry: "Import",
    employee_range: "501-1000",
    confidence: 0.7,
    sources: ["mock_web"],
  }),
  leadCase("lead-007", "company \"Lucerne Publishing\" domain lucerne.pub industry Media confidence 0.88", {
    company_name: "Lucerne Publishing",
    domain: "lucerne.pub",
    industry: "Media",
    employee_range: "51-200",
    confidence: 0.88,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-008", "HR note: Adventure Works — adventureworks.example — cycling retail — 40 ppl", {
    company_name: "Adventure Works",
    domain: "adventureworks.example",
    industry: "cycling retail",
    employee_range: "11-50",
    confidence: 0.85,
    sources: ["mock_web"],
  }),
  leadCase("lead-009", "domain: humongous.example company Humongous Insurance industry Insurance", {
    company_name: "Humongous Insurance",
    domain: "humongous.example",
    industry: "Insurance",
    employee_range: "1000+",
    confidence: 0.92,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-010", "Graphite University graphite.edu education sector 900 students staff 120", {
    company_name: "Graphite University",
    domain: "graphite.edu",
    industry: "education",
    employee_range: "51-200",
    confidence: 0.78,
    sources: ["mock_web"],
  }),
  leadCase("lead-011", "company_name Blue Yonder domain blueyonder.example industry Aviation", {
    company_name: "Blue Yonder",
    domain: "blueyonder.example",
    industry: "Aviation",
    employee_range: "201-500",
    confidence: 0.83,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-012", "VanArsdel domain vanarsdel.example industry Legal confidence 0.77", {
    company_name: "VanArsdel",
    domain: "vanarsdel.example",
    industry: "Legal",
    employee_range: "11-50",
    confidence: 0.77,
    sources: ["mock_web"],
  }),
  leadCase("lead-013", "Trey Research trey.example R&D consulting 60 employees", {
    company_name: "Trey Research",
    domain: "trey.example",
    industry: "R&D consulting",
    employee_range: "51-200",
    confidence: 0.81,
    sources: ["mock_catalog"],
  }),
  leadCase("lead-014", "company: Fourth Coffee domain fourthcoffee.example industry Hospitality", {
    company_name: "Fourth Coffee",
    domain: "fourthcoffee.example",
    industry: "Hospitality",
    employee_range: "11-50",
    confidence: 0.79,
    sources: ["mock_web"],
  }),
  leadCase("lead-015", "Litware Inc litware.example software 220 employees confidence 0.86", {
    company_name: "Litware Inc",
    domain: "litware.example",
    industry: "software",
    employee_range: "201-500",
    confidence: 0.86,
    sources: ["mock_catalog"],
  }),
];

const searchPrompts = [
  'Find catalog items for query: "stainless bolts"',
  "Search catalog for SKU PROD-7 availability",
  "Lookup product stock for query: \"rubber hose\"",
  "I need to find widgets in the catalog — query: \"widget\"",
  "Search the catalog for fasteners limit 10",
  "Catalog search: query \"enamel pin\"",
];

const emailPrompts = [
  'Draft an email to lead@example.com subject "Follow up" body mention pricing',
  "Write a follow-up email to buyer@acme.example about the proposal",
  "Create draft email to recipient: sales@northwind.example subject Pilot plan body short intro",
  "Email outreach to partner@contoso.io subject Partnership body schedule a call",
  "Reply draft to customer@fabrikam.test subject Re: shipment body apologize for delay",
  "Draft outreach email to hello@tailspin.example subject Demo invite body offer Tuesday slot",
];

const agentCases: EvalCase[] = [
  ...searchPrompts.map((prompt, i) =>
    toolCase(`agent-search-${String(i + 1).padStart(2, "0")}`, prompt, "search_catalog", {
      query: prompt.match(/"([^"]+)"/)?.[1] ?? "widget",
    }),
  ),
  ...emailPrompts.map((prompt, i) =>
    toolCase(`agent-email-${String(i + 1).padStart(2, "0")}`, prompt, "create_draft_email", {
      to: prompt.match(/([^\s,;]+@[^\s,;]+)/)?.[1] ?? "lead@example.com",
    }),
  ),
];

export const GOLD_CASES: EvalCase[] = [
  ...productCases,
  ...leadCases,
  ...agentCases,
];