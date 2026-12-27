/*
 * Odoo, with methods on its types.
 *
 * Everything this realm declares is still in realm.yml and its folders; this file adds only what
 * realm.yml cannot say: that the classes in wasm/handlers.ts are its types, so a customer, a deal or
 * an invoice found by a query can be asked about itself. The metadata below is realm.yml's, word for
 * word, because beside a realm.ts the host reads it from here and not from realm.yml.
 * tests/realm.test.ts holds the two to each other.
 */
import { defineRealm } from "@embabel/realm-types";

export default defineRealm({
  name: "odoo",
  description:
    "Odoo CRM deals, customers, invoices and chatter, read live through its JSON-2 API. Over Odoo's OWN middle tier, never the database: CRM deals, partners (companies and the people at them, with the company hierarchy), unpaid invoices, orders, chatter, meetings and activities, as virtual types that fill the business vocabulary's Opportunity, CrmAccount, AccountContact, AccountNote, Meeting and FollowUp. Every filter a question writes on status, stage, owner, name, amount or date is applied by Odoo's own domain, a single company or deal is one call, and every relation is one the ORM declares — nothing is guessed. Ships a skill that teaches a coding agent to extend the realm for a customer's custom modules by reading fields_get through this same API.",
  version: "0.3.0",
  requires: { "business-vocabulary": "0.1.5" },
  author: "Rod Johnson",
  category: "customers",
  tags: ["integrations", "erp", "crm"],
  optionalLabels: ["DiffbotOrganization", "NewsItem"],
  host: "wasm",
});
