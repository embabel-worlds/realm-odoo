/*
 * Odoo, with methods on its types.
 *
 * Everything this realm declares is still in realm.yml and its folders; this file adds only what
 * realm.yml cannot say: that the classes in wasm/handlers.ts are its types, so a customer, a deal or
 * an invoice found by a query can be asked about itself, and the operations their methods write with. The
 * metadata below is realm.yml's, word for word, because beside a realm.ts the host reads it from here
 * and not from realm.yml. tests/realm.test.ts holds the two to each other.
 */
import { defineRealm } from "@embabel/realm-types";

export default defineRealm({
  name: "odoo",
  description:
    "Odoo CRM deals, customers, invoices and chatter, read live through its JSON-2 API. Over Odoo's OWN middle tier, never the database: CRM deals, partners (companies and the people at them, with the company hierarchy), unpaid invoices, orders, chatter, meetings and activities, as virtual types that fill the business vocabulary's Opportunity, CrmAccount, AccountContact, AccountNote, Meeting and FollowUp. Every filter a question writes on status, stage, owner, name, amount or date is applied by Odoo's own domain, a single company or deal is one call, and every relation is one the ORM declares — nothing is guessed. Ships a skill that teaches a coding agent to extend the realm for a customer's custom modules by reading fields_get through this same API.",
  version: "0.4.0",
  requires: { "business-vocabulary": "0.1.5" },
  author: "Rod Johnson",
  category: "customers",
  tags: ["integrations", "erp", "crm"],
  optionalLabels: ["DiffbotOrganization", "NewsItem"],
  host: "wasm",
  // Named as the variable apis/apis.yml reads, so one key set in Settings serves both.
  credentials: {
    ODOO_API_KEY: { kind: "bearer", provider: "Odoo", description: "An Odoo API key, for everything the methods write: notes, follow-ups, calls and changes to deals." },
  },
  /*
   * The operations the methods write with. A method may only call an API declared here, and not one with the
   * realm's own name; what only reads stays in apis/apis.yml, which says why.
   *
   * It names a `credential` and no `tokenEnv`, and that keeps its operations to the methods: Worlds leaves such an
   * API out of what can be called directly. So a method decides which fields are sent, and what a request says of
   * the customer or the deal is what a method read from Odoo.
   *
   * An API that lists writes has to list a read too, and only a GET counts as one. JSON-2 has none, so it lists
   * Odoo's health check, which reads no record. No method calls it.
   */
  apis: {
    odoowrites: {
      url: "apis/odoo-writes.json",
      type: "openapi",
      auth: "bearer",
      credential: "ODOO_API_KEY",
      operationIds: ["odooHealth"],
      writeOperationIds: ["partnerMessagePost", "partnerActivitySchedule", "leadActivitySchedule", "calendarEventCreate", "leadWrite"],
    },
  },
});
