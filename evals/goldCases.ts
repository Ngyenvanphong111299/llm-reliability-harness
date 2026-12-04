export interface EvalCase {
  id: string;
  task: "product_extraction" | "lead_research" | "agent_tools";
  prompt: string;
  gold?: Record<string, unknown>;
  scored_fields?: string[];
  expected_tool?: string;
  gold_args?: Record<string, unknown>;
}

const LEAD_INSTRUCTION =
  "Extract lead research JSON: company_name, domain, industry, employee_range, confidence (low|medium|high), sources (array of https URL strings). Use only facts below.\n";

function productCase(
  id: string,
  prompt: string,
  gold: Record<string, unknown>,
): EvalCase {
  return { id, task: "product_extraction", prompt, gold };
}

function leadCase(id: string, facts: string, gold: Record<string, unknown>): EvalCase {
  return {
    id,
    task: "lead_research",
    prompt: `${LEAD_INSTRUCTION}${facts}`,
    gold,
  };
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
    'Extract product JSON (sku, name, price_usd, category, in_stock). SKU: PROD-1 price: $12.00 product: "Widget 1" category: hardware in_stock: true',
    { sku: "PROD-1", name: "Widget 1", price_usd: 12, category: "hardware", in_stock: true },
  ),
  productCase(
    "prod-002",
    "Item PROD-2 — Bolt Kit, USD 8.50, in stock, category: fasteners",
    { sku: "PROD-2", name: "Bolt Kit", price_usd: 8.5, category: "fasteners", in_stock: true },
  ),
  productCase(
    "prod-003",
    `Extract product JSON. Messy listing:\nSKU=PROD-3\nprice €19.00 (use price_usd 20.50)\nname: Widget C\ncategory: hardware\nin_stock: false`,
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
    "SKU PROD-6, product: Valve, price $110.99, category: hardware, in_stock: false",
    { sku: "PROD-6", name: "Valve", price_usd: 110.99, category: "hardware", in_stock: false },
  ),
  productCase(
    "prod-007",
    "Table row | PROD-7 | Clamp | $6.00 | tools | yes |",
    { sku: "PROD-7", name: "Clamp", price_usd: 6, category: "tools", in_stock: true },
  ),
  productCase(
    "prod-008",
    'price: 15.50 USD, sku PROD-8, name "Tape Roll", category: hardware, in_stock: true',
    { sku: "PROD-8", name: "Tape Roll", price_usd: 15.5, category: "hardware", in_stock: true },
  ),
  productCase(
    "prod-009",
    "PROD-9 Widget D price $0.99 (clearance) in_stock false category clearance",
    { sku: "PROD-9", name: "Widget D", price_usd: 0.99, category: "clearance", in_stock: false },
  ),
  productCase(
    "prod-010",
    "PROD-10, Enamel Pin, price_usd 6.40, category gifts, in stock",
    { sku: "PROD-10", name: "Enamel Pin", price_usd: 6.4, category: "gifts", in_stock: true },
  ),
  productCase(
    "prod-011",
    "PROD-11 — description only: Steel Bracket $22 — category: structural — stocked",
    { sku: "PROD-11", name: "Steel Bracket", price_usd: 22, category: "structural", in_stock: true },
  ),
  productCase(
    "prod-012",
    'partial: sku PROD-12 name "Cable" price $3 category electrical in_stock true',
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
  leadCase(
    "lead-001",
    'company_name: "Northwind Traders"\ndomain: northwind.example\nindustry: Retail\nemployee_range: 51-200\nconfidence: medium\nsources: ["https://northwind.example/about"]',
    {
      company_name: "Northwind Traders",
      domain: "northwind.example",
      industry: "Retail",
      employee_range: "51-200",
      confidence: "medium",
      sources: ["https://northwind.example/about"],
    },
  ),
  leadCase(
    "lead-002",
    "company_name: Contoso LLC\ndomain: contoso.io\nindustry: B2B SaaS\nemployee_range: 51-200\nconfidence: medium\nsources: [\"https://contoso.io/about\"]\nNote: ~120 employees",
    {
      company_name: "Contoso LLC",
      domain: "contoso.io",
      industry: "B2B SaaS",
      employee_range: "51-200",
      confidence: "medium",
      sources: ["https://contoso.io/about"],
    },
  ),
  leadCase(
    "lead-003",
    "company_name: ACME CORP\ndomain: acme.example\nindustry: manufacturing\nemployee_range: 201-500\nconfidence: low\nsources: [\"https://acme.example/notes\"]",
    {
      company_name: "ACME CORP",
      domain: "acme.example",
      industry: "manufacturing",
      employee_range: "201-500",
      confidence: "low",
      sources: ["https://acme.example/notes"],
    },
  ),
  leadCase(
    "lead-004",
    "company_name: Fabrikam\ndomain: fabrikam.test\nindustry: Logistics\nemployee_range: 51-200\nconfidence: high\nsources: [\"https://fabrikam.test/team\"]",
    {
      company_name: "Fabrikam",
      domain: "fabrikam.test",
      industry: "Logistics",
      employee_range: "51-200",
      confidence: "high",
      sources: ["https://fabrikam.test/team"],
    },
  ),
  leadCase(
    "lead-005",
    "company_name: Tailspin Toys\ndomain: tailspin.example\nindustry: Retail toys\nemployee_range: 11-50\nconfidence: medium\nsources: [\"https://tailspin.example/company\"]",
    {
      company_name: "Tailspin Toys",
      domain: "tailspin.example",
      industry: "Retail toys",
      employee_range: "11-50",
      confidence: "medium",
      sources: ["https://tailspin.example/company"],
    },
  ),
  leadCase(
    "lead-006",
    "company_name: Wide World Importers\ndomain: wide-world.example\nindustry: Import\nemployee_range: 501-1000\nconfidence: low\nsources: [\"https://wide-world.example/hr\"]",
    {
      company_name: "Wide World Importers",
      domain: "wide-world.example",
      industry: "Import",
      employee_range: "501-1000",
      confidence: "low",
      sources: ["https://wide-world.example/hr"],
    },
  ),
  leadCase(
    "lead-007",
    "company_name: Lucerne Publishing\ndomain: lucerne.pub\nindustry: Media\nemployee_range: 51-200\nconfidence: high\nsources: [\"https://lucerne.pub/about\"]",
    {
      company_name: "Lucerne Publishing",
      domain: "lucerne.pub",
      industry: "Media",
      employee_range: "51-200",
      confidence: "high",
      sources: ["https://lucerne.pub/about"],
    },
  ),
  leadCase(
    "lead-008",
    "company_name: Adventure Works\ndomain: adventureworks.example\nindustry: cycling retail\nemployee_range: 11-50\nconfidence: medium\nsources: [\"https://adventureworks.example/team\"]",
    {
      company_name: "Adventure Works",
      domain: "adventureworks.example",
      industry: "cycling retail",
      employee_range: "11-50",
      confidence: "medium",
      sources: ["https://adventureworks.example/team"],
    },
  ),
  leadCase(
    "lead-009",
    "company_name: Humongous Insurance\ndomain: humongous.example\nindustry: Insurance\nemployee_range: 1000+\nconfidence: high\nsources: [\"https://humongous.example/corp\"]",
    {
      company_name: "Humongous Insurance",
      domain: "humongous.example",
      industry: "Insurance",
      employee_range: "1000+",
      confidence: "high",
      sources: ["https://humongous.example/corp"],
    },
  ),
  leadCase(
    "lead-010",
    "company_name: Graphite University\ndomain: graphite.edu\nindustry: education\nemployee_range: 51-200\nconfidence: medium\nsources: [\"https://graphite.edu/facts\"]",
    {
      company_name: "Graphite University",
      domain: "graphite.edu",
      industry: "education",
      employee_range: "51-200",
      confidence: "medium",
      sources: ["https://graphite.edu/facts"],
    },
  ),
  leadCase(
    "lead-011",
    "company_name: Blue Yonder\ndomain: blueyonder.example\nindustry: Aviation\nemployee_range: 201-500\nconfidence: medium\nsources: [\"https://blueyonder.example/about\"]",
    {
      company_name: "Blue Yonder",
      domain: "blueyonder.example",
      industry: "Aviation",
      employee_range: "201-500",
      confidence: "medium",
      sources: ["https://blueyonder.example/about"],
    },
  ),
  leadCase(
    "lead-012",
    "company_name: VanArsdel\ndomain: vanarsdel.example\nindustry: Legal\nemployee_range: 11-50\nconfidence: low\nsources: [\"https://vanarsdel.example/team\"]",
    {
      company_name: "VanArsdel",
      domain: "vanarsdel.example",
      industry: "Legal",
      employee_range: "11-50",
      confidence: "low",
      sources: ["https://vanarsdel.example/team"],
    },
  ),
  leadCase(
    "lead-013",
    "company_name: Trey Research\ndomain: trey.example\nindustry: R&D consulting\nemployee_range: 51-200\nconfidence: medium\nsources: [\"https://trey.example/about\"]",
    {
      company_name: "Trey Research",
      domain: "trey.example",
      industry: "R&D consulting",
      employee_range: "51-200",
      confidence: "medium",
      sources: ["https://trey.example/about"],
    },
  ),
  leadCase(
    "lead-014",
    "company_name: Fourth Coffee\ndomain: fourthcoffee.example\nindustry: Hospitality\nemployee_range: 11-50\nconfidence: medium\nsources: [\"https://fourthcoffee.example/info\"]",
    {
      company_name: "Fourth Coffee",
      domain: "fourthcoffee.example",
      industry: "Hospitality",
      employee_range: "11-50",
      confidence: "medium",
      sources: ["https://fourthcoffee.example/info"],
    },
  ),
  leadCase(
    "lead-015",
    "company_name: Litware Inc\ndomain: litware.example\nindustry: software\nemployee_range: 201-500\nconfidence: high\nsources: [\"https://litware.example/company\"]",
    {
      company_name: "Litware Inc",
      domain: "litware.example",
      industry: "software",
      employee_range: "201-500",
      confidence: "high",
      sources: ["https://litware.example/company"],
    },
  ),
];

const agentCases: EvalCase[] = [
  toolCase(
    "agent-search-01",
    'Find catalog items for query: "stainless bolts"',
    "search_catalog",
    { query: "stainless bolts" },
  ),
  toolCase(
    "agent-search-02",
    "Search catalog for SKU PROD-7 availability",
    "search_catalog",
    { query: "PROD-7" },
  ),
  toolCase(
    "agent-search-03",
    'Lookup product stock for query: "rubber hose"',
    "search_catalog",
    { query: "rubber hose" },
  ),
  toolCase(
    "agent-search-04",
    'I need to find widgets in the catalog — query: "widget"',
    "search_catalog",
    { query: "widget" },
  ),
  toolCase(
    "agent-search-05",
    "Search the catalog for fasteners limit 10",
    "search_catalog",
    { query: "fasteners", limit: 10 },
  ),
  toolCase(
    "agent-search-06",
    'Catalog search: query "enamel pin"',
    "search_catalog",
    { query: "enamel pin" },
  ),
  toolCase(
    "agent-email-01",
    'Draft an email to lead@example.com subject "Follow up" body mention pricing',
    "create_draft_email",
    { to: "lead@example.com" },
  ),
  toolCase(
    "agent-email-02",
    "Write a follow-up email to buyer@acme.example about the proposal",
    "create_draft_email",
    { to: "buyer@acme.example" },
  ),
  toolCase(
    "agent-email-03",
    "Create draft email to recipient: sales@northwind.example subject Pilot plan body short intro",
    "create_draft_email",
    { to: "sales@northwind.example" },
  ),
  toolCase(
    "agent-email-04",
    "Email outreach to partner@contoso.io subject Partnership body schedule a call",
    "create_draft_email",
    { to: "partner@contoso.io" },
  ),
  toolCase(
    "agent-email-05",
    "Reply draft to customer@fabrikam.test subject Re: shipment body apologize for delay",
    "create_draft_email",
    { to: "customer@fabrikam.test" },
  ),
  toolCase(
    "agent-email-06",
    "Draft outreach email to hello@tailspin.example subject Demo invite body offer Tuesday slot",
    "create_draft_email",
    { to: "hello@tailspin.example" },
  ),
];

export const GOLD_CASES: EvalCase[] = [
  ...productCases,
  ...leadCases,
  ...agentCases,
];