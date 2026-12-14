import {catalogueItemInput,priceText} from './catalogue-item-input.js';
import {z} from 'zod';
import { importCustomers, customerImportSchema } from "./customer-import.js";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../db/transaction.js";
import { HttpError } from "../http/errors.js";
import { canWriteMaster } from "./permissions.js";
import { canSeeBessCost, isBessEquipment } from "../http/cost-visibility.js";

export class MastersRepository {
  constructor(
    private pool: Pool | PoolClient,
    private serial = false,
  ) {}
  async customerImport(
    actor: string,
    input: unknown,
    expected?: string,
    confirmedBackup?: boolean,
  ) {
    const parsed = customerImportSchema.safeParse(input);
    if (!parsed.success)
      throw new HttpError(
        400,
        "Check the six customer fields; phone numbers must be text.",
      );
    return importCustomers(
      this.pool as Pool,
      actor,
      parsed.data,
      expected,
      confirmedBackup,
    );
  }
  async list() {
    const queries = [
      "SELECT * FROM customers c WHERE NOT EXISTS(SELECT 1 FROM test_workflow_archives a WHERE a.key LIKE 'LOCAL-REVIEW-SAMPLES-%' AND (a.records->'portalCustomerIds' ? c.id::text)) ORDER BY id",
      "SELECT s.*,c.name AS customer_name FROM sites s JOIN customers c ON c.id=s.customer_id WHERE NOT EXISTS(SELECT 1 FROM test_workflow_archives a WHERE a.key LIKE 'LOCAL-REVIEW-SAMPLES-%' AND (a.records->'portalSiteIds' ? s.id::text OR a.records->'portalCustomerIds' ? c.id::text)) ORDER BY s.id",
      "SELECT * FROM brands ORDER BY id",
      "SELECT DISTINCT ON(r.key) r.*,i.unit,i.item_group,i.pricing_basis,i.default_category FROM rate_versions r JOIN item_master i ON i.key=r.key ORDER BY r.key,r.version DESC",
      "SELECT DISTINCT ON(key) * FROM rule_versions ORDER BY key,version DESC",
      `SELECT DISTINCT ON(i.key) i.key,i.unit,i.display_name,i.item_group,s.specification AS approved_specification,
    s.status,s.notes,s.version FROM item_master i JOIN item_spec_versions s ON s.key=i.key ORDER BY i.key,s.version DESC`,
      "SELECT * FROM inverter_configurations ORDER BY total_kw,configuration",
      "SELECT * FROM costing_classifications",
      "SELECT * FROM master_imports",
      "SELECT * FROM inventory_catalogue_final_current ORDER BY item_id",
      "SELECT * FROM engineering_profiles_current ORDER BY key",
      "SELECT * FROM inventory_item_aliases_current ORDER BY alias",
    ];
    const results = [];
    if (this.serial) {
      for (const sql of queries) results.push(await this.pool.query(sql));
    } else
      results.push(
        ...(await Promise.all(queries.map((sql) => this.pool.query(sql)))),
      );
    const [
      customers,
      sites,
      brands,
      rates,
      rules,
      items,
      inverters,
      classifications,
      imports, catalogue, engineeringProfiles, itemAliases,
    ] = results;
    return {
      customers: customers.rows,
      sites: sites.rows,
      brands: brands.rows,
      rates: rates.rows.map(r=>({...r,pt_item_ids:catalogue.rows.filter(i=>i.rate_key===r.key).map(i=>i.item_id).join(" · ")})),
      rules: rules.rows,
      items: items.rows,
      inverters: inverters.rows,
      classifications: classifications.rows,
      imports: imports.rows,
      catalogue: catalogue.rows,
      engineeringProfiles: engineeringProfiles.rows,
      itemAliases: itemAliases.rows,
    };
  }
  private async catalogueAccess(c:Pool|PoolClient,actor:string){
    const user=(await c.query('SELECT active,role FROM users WHERE id=$1 FOR SHARE',[actor])).rows[0];
    const dispatcher=user?.active&&user.role==='Inventory'&&(await c.query("SELECT 1 FROM inventory_material_access WHERE user_id=$1 AND capability='dispatcher' LIMIT 1",[actor])).rowCount;
    if(!user?.active||!['Admin','Management','Coordinator'].includes(user.role)&&!dispatcher)throw new HttpError(403,'Item database editing access required.');
    return user.role as string;
  }
  async catalogueDescriptions(actor:string){
    await this.catalogueAccess(this.pool,actor);
    const rows=(await this.pool.query('SELECT item_id,version,payload FROM inventory_catalogue_final_current ORDER BY item_id')).rows;
    const keys=['itemId','commercialDescription','technicalDescription','itemGroup','category','unit','brandCategory','itemType','status'];
    return {catalogue:rows.map(row=>({...row,payload:Object.fromEntries(keys.filter(k=>k in row.payload).map(k=>[k,row.payload[k]]))}))};
  }
  async createCatalogueItem(actor:string,raw:unknown){
    const parsed=catalogueItemInput.safeParse(raw);
    if(!parsed.success)throw new HttpError(400,parsed.error.issues.find(i=>i.code!=='unrecognized_keys'&&/price/i.test(i.message))?.message??'Enter the item ID, description, group and unit. Other pricing fields are not accepted here.');
    const input=parsed.data;
    return transaction(this.pool as Pool,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(742019002)');
      const role=await this.catalogueAccess(c,actor);
      if(input.useInQuotations)await this.requireQuotationPricing(role,{key:input.itemId,group:input.itemGroup});
      const duplicate=(await c.query(`SELECT 1 FROM inventory_catalogue_final_current WHERE lower(btrim(item_id))=lower($1)
        UNION ALL SELECT 1 FROM inventory_catalogue_versions WHERE lower(btrim(item_id))=lower($1)
        UNION ALL SELECT 1 FROM inventory_item_aliases_current WHERE lower(btrim(alias))=lower($1)
        UNION ALL SELECT 1 FROM inventory_final_stock_aliases WHERE lower(btrim(old_id))=lower($1)
        UNION ALL SELECT 1 FROM item_master WHERE lower(btrim(key))=lower($1) LIMIT 1`,[input.itemId])).rowCount;
      if(duplicate)throw new HttpError(409,'This item ID or an existing alias is already recorded. Search for the existing item.');
      let rateKey:string|null=null;
      if(input.useInQuotations){
        rateKey=input.itemId;
        await this.addQuotationCostItem(c,actor,{key:rateKey,unit:input.unit,name:input.commercialDescription,group:input.itemGroup,specification:input.technicalDescription},input.costPrice);
      }
      const payload={itemId:input.itemId,commercialDescription:input.commercialDescription,technicalDescription:input.technicalDescription||input.commercialDescription,itemGroup:input.itemGroup,category:input.itemGroup,unit:input.unit,brandCategory:input.brandCategory||'General',itemType:input.itemType,status:'Needs review',
        reviewNotes:rateKey?'Created in the Items database for quotations with a buying price. Warehouse stock link remains unrecorded.':'Created in the Items database. Rate and warehouse stock links remain unrecorded.',...(rateKey?{}:{rateLinkPending:true})};
      const saved=(await c.query('INSERT INTO inventory_catalogue_versions(item_id,version,payload,rate_key) VALUES($1,1,$2,$3) RETURNING *',[input.itemId,payload,rateKey])).rows[0];
      await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'master.catalogue-item.created:'+JSON.stringify({itemId:input.itemId,version:1,...(rateKey?{costPrice:input.costPrice}:{})})]);
      return saved;
    });
  }
  /** Rate-master rows for an item added for quotations (migration 324): the BOQ product list offers it and
   * pricing adds markup to its buying cost, using the 'other' category until Management classifies it.
   * With no cost it is 0 marked Needs Rate, shown as "price pending". */
  private async addQuotationCostItem(c:PoolClient,actor:string,item:{key:string;unit:string;name:string;group:string;specification:string},costPrice:string|null){
    await c.query("INSERT INTO item_master(key,unit,display_name,item_group,pricing_basis,default_category) VALUES($1,$2,$3,$4,'cost','other')",[item.key,item.unit,item.name,item.group]);
    await c.query("INSERT INTO item_spec_versions(key,version,specification,status,notes,created_by) VALUES($1,1,$2,'Needs review',$3,$4)",[item.key,item.specification||null,'Added for quotations with its Item ID; specification needs review.',actor]);
    await c.query('INSERT INTO rate_versions(key,version,rate,status,notes,created_by) VALUES($1,1,$2,$3,$4,$5)',[item.key,costPrice??'0',costPrice===null?'Needs Rate':'Active',costPrice===null?'Buying price pending.':'Buying cost per unit before sales tax.',actor]);
  }
  private async requireQuotationPricing(role:string,item:{key:string;group:string}){
    // Buying prices follow the rate-master write rule (permissions.ts); BESS prices stay with cost-cleared roles.
    if(!canWriteMaster(role,'rates',item.key))throw new HttpError(403,'Only Coordination or Admin can add an item with a quotation price.');
    if(isBessEquipment({key:item.key,item_group:item.group})&&!canSeeBessCost(role))throw new HttpError(403,'BESS equipment prices are restricted to Management.');
  }
  /** An existing Item ID with no price link joins quotations with a buying price. Its catalogue entry gains
   * a new version linked to the price; earlier versions and saved documents are unchanged. */
  async enableQuotationUse(actor:string,raw:unknown){
    const parsed=z.object({itemId:z.string().trim().min(1).max(200),version:z.number().int().positive(),costPrice:priceText.nullable()}).strict().safeParse(raw);
    if(!parsed.success)throw new HttpError(400,parsed.error.issues.find(i=>i.code!=='unrecognized_keys'&&/price/i.test(i.message))?.message??'Choose the item and enter a price, or leave it blank.');
    const input=parsed.data;
    return transaction(this.pool as Pool,async c=>{
      await c.query('SELECT pg_advisory_xact_lock(742019002)');
      const role=await this.catalogueAccess(c,actor);
      const current=(await c.query('SELECT * FROM inventory_catalogue_final_current WHERE item_id=$1',[input.itemId])).rows[0];
      if(!current)throw new HttpError(404,'Item ID not found.');
      if(current.version!==input.version)throw new HttpError(409,'This item changed. Refresh and try again.');
      if(current.rate_key)throw new HttpError(409,'This item is already priced through costing or quotations.');
      await this.requireQuotationPricing(role,{key:current.item_id,group:current.payload.itemGroup});
      if((await c.query('SELECT 1 FROM item_master WHERE lower(btrim(key))=lower($1)',[current.item_id])).rowCount)throw new HttpError(409,'A costing item with this ID already exists. Ask Management to link it.');
      await this.addQuotationCostItem(c,actor,{key:current.item_id,unit:current.payload.unit,name:current.payload.commercialDescription,group:current.payload.itemGroup,specification:current.payload.technicalDescription===current.payload.commercialDescription?'':current.payload.technicalDescription??''},input.costPrice);
      const {rateLinkPending:_pending,...rest}=current.payload;
      const payload={...Object.fromEntries(Object.entries(rest).filter(([k])=>!['finalStockId','stockUnits','stockDescription','stockIdentityStatus'].includes(k))),reviewNotes:'Linked for quotations with a buying price. Warehouse stock link remains as before.'};
      const saved=(await c.query('INSERT INTO inventory_catalogue_versions(item_id,version,payload,rate_key) VALUES($1,$2,$3,$4) RETURNING *',[current.item_id,current.version+1,payload,current.item_id])).rows[0];
      await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,'master.catalogue-item.quotation-use:'+JSON.stringify({itemId:current.item_id,beforeVersion:current.version,afterVersion:current.version+1,costPrice:input.costPrice})]);
      return {item_id:saved.item_id,version:saved.version};
    });
  }
  /** Version only customer-facing wording; technical data and costing remain untouched. */
  async saveCommercialDescription(actor: string, itemId: string, version: number, description: string) {
    if (!itemId || !Number.isInteger(version) || version < 1 || !description.trim() || description.trim().length > 1500)
      throw new HttpError(400, "Enter a commercial description of up to 1,500 characters.");
    return transaction(this.pool as Pool, async c => {
      await c.query("SELECT pg_advisory_xact_lock(742019002)");
      await this.catalogueAccess(c,actor);
      const current = (await c.query("SELECT * FROM inventory_catalogue_final_current WHERE item_id=$1", [itemId])).rows[0];
      if (!current) throw new HttpError(404, "Item ID not found.");
      if (current.version !== version) throw new HttpError(409, "This item changed. Refresh and review its latest description.");
      const wording = description.trim();
      if (current.payload.commercialDescription === wording) return current;
      const payload = {...current.payload, commercialDescription: wording};
      const saved = (await c.query("INSERT INTO inventory_catalogue_versions(item_id,version,payload,rate_key) VALUES($1,$2,$3,$4) RETURNING *", [itemId, version + 1, payload, current.rate_key])).rows[0];
      await c.query("INSERT INTO audit_log(user_id,action) VALUES($1,$2)", [actor, `master.commercial-description.changed:${JSON.stringify({itemId, beforeVersion:version, afterVersion:version+1, before:current.payload.commercialDescription, after:wording})}`]);
      return saved;
    });
  }
  private async resolveRateKey(key: string, pool: Pool | PoolClient = this.pool) {
    const row = (await pool.query(`SELECT rate_key FROM inventory_catalogue_final_current WHERE item_id=$1 UNION ALL SELECT c.rate_key FROM inventory_item_aliases_current a JOIN inventory_catalogue_final_current c ON c.item_id=a.item_id WHERE a.alias=$1 LIMIT 1`, [key])).rows[0];
    return row?.rate_key || key;
  }
  async save(
    actor: string,
    kind: "customers" | "sites" | "brands" | "rates" | "rules" | "items",
    id: string,
    version: number,
    values: Record<string, unknown>,
    changeReason = "",
  ) {
    try {
      return await transaction(this.pool as Pool, async (c) => {
        // Serializes writes, allocates stable customer IDs and avoids version races across processes.
        await c.query("SELECT pg_advisory_xact_lock(742019002)");
        if (kind === "rates") id = await this.resolveRateKey(id, c);
        const user = (
          await c.query("SELECT active,role FROM users WHERE id=$1 FOR SHARE", [
            actor,
          ])
        ).rows[0];
        if (!user?.active || !canWriteMaster(user.role, kind, id))
          throw new HttpError(
            403,
            "You do not have permission to change this master record.",
          );
        let nextId = id;
        const previousCustomer=kind==='customers'&&id!=='new'?(await c.query('SELECT * FROM customers WHERE id=$1 FOR UPDATE',[id])).rows[0]:undefined;
        if(user.role==='Coordinator'&&previousCustomer){
          if(!changeReason.trim())throw new HttpError(400,'Enter a reason for the customer update.');
          if(values.short_code!==previousCustomer.short_code||values.status!==previousCustomer.status)throw new HttpError(403,'Customer short code and status can only be changed by Admin.');
        }
        const previousSite = kind === "sites" ? (await c.query("SELECT code,version FROM sites WHERE id=$1 FOR UPDATE", [id])).rows[0] : undefined;
        if (kind === "rates" || kind === "rules" || kind === "items") {
          const table =
            kind === "rates"
              ? "rate_versions"
              : kind === "rules"
                ? "rule_versions"
                : "item_spec_versions";
          const old = (
            await c.query(
              `SELECT * FROM ${table} WHERE key=$1 ORDER BY version DESC LIMIT 1`,
              [id],
            )
          ).rows[0];
          if (!old) throw new HttpError(404, "Master record not found.");
          if (old.version !== version)
            throw new HttpError(
              409,
              "This record changed. Refresh and review the latest version.",
            );
          if (kind === "rates")
            await c.query(
              "INSERT INTO rate_versions(key,version,rate,status,notes,created_by) VALUES($1,$2,$3,$4,$5,$6)",
              [
                id,
                version + 1,
                values.rate,
                values.status,
                values.notes,
                actor,
              ],
            );
          else if (kind === "rules")
            await c.query(
              "INSERT INTO rule_versions(key,version,rule_group,setting,value,notes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
              [
                id,
                version + 1,
                old.rule_group,
                old.setting,
                values.value,
                values.notes,
                actor,
              ],
            );
          else
            await c.query(
              "INSERT INTO item_spec_versions(key,version,specification,status,notes,created_by) VALUES($1,$2,$3,$4,$5,$6)",
              [
                id,
                version + 1,
                values.approved_specification || null,
                values.status,
                values.notes,
                actor,
              ],
            );
        } else if (kind === "customers" && id === "new") {
          nextId = String(
            (
              await c.query(
                "SELECT COALESCE(max(id),-1)+1 AS id FROM customers",
              )
            ).rows[0].id,
          );
          await c.query(
            "INSERT INTO customers(id,name,short_code,contact_person,phone,email,address,status,notes,city,province,ntn,strn) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
            [
              nextId,
              values.name,
              values.short_code,
              values.contact_person,
              values.phone,
              values.email,
              values.address,
              values.status,
              values.notes,
              values.city ?? "",
              values.province ?? "",
              values.ntn ?? "",
              values.strn ?? "",
            ],
          );
        } else {
          const columns =
            kind === "customers"
              ? [
                  ...(values.city !== undefined ? ["city"] : []),
                  ...(values.province !== undefined ? ["province"] : []),
                  ...(values.ntn !== undefined ? ["ntn"] : []),
                  ...(values.strn !== undefined ? ["strn"] : []),
                  "name",
                  "short_code",
                  "contact_person",
                  "phone",
                  "email",
                  "address",
                  "status",
                  "notes",
                ]
              : kind === "sites"
                ? ["name", "code", "location", "status"]
                : ["status", "notes"];
          const result = await c.query(
            `UPDATE ${kind} SET ${columns.map((col, i) => `${col}=$${i + 1}`).join(",")},version=version+1 WHERE id=$${columns.length + 1} AND version=$${columns.length + 2} RETURNING id`,
            [...columns.map((col) => values[col]), id, version],
          );
          if (!result.rowCount)
            throw new HttpError(
              409,
              "This record changed or no longer exists. Refresh and review the latest version.",
            );
        }
        await c.query("INSERT INTO audit_log(user_id,action) VALUES($1,$2)", [
          actor,
          `master.${kind}.${nextId}.${id === "new" ? "created" : "updated"}`,
        ]);
        if (previousSite && previousSite.code !== values.code)
          await c.query("INSERT INTO audit_log(user_id,action) VALUES($1,$2)", [actor, `master.site-code.changed:${JSON.stringify({siteId: nextId, before: previousSite.code, after: values.code, beforeVersion: previousSite.version, afterVersion: previousSite.version + 1, reason: changeReason})}`]);
        if(previousCustomer){const after=(await c.query('SELECT * FROM customers WHERE id=$1',[id])).rows[0];await c.query('INSERT INTO audit_log(user_id,action) VALUES($1,$2)',[actor,`master.customer.changed:${JSON.stringify({customerId:id,before:previousCustomer,after,reason:changeReason})}`]);}
        return { id: nextId };
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "code" in error &&
        error.code === "23505"
      )
        throw new HttpError(
          409,
          "That customer short code already exists. Use a unique code.",
        );
      throw error;
    }
  }
  async history(kind: "rates" | "rules" | "items", key: string) {
    if (kind === "rates") key = await this.resolveRateKey(key);
    const table =
      kind === "rates"
        ? "rate_versions"
        : kind === "rules"
          ? "rule_versions"
          : "item_spec_versions";
    return (
      await this.pool.query(
        `SELECT * FROM ${table} WHERE key=$1 ORDER BY version DESC`,
        [key],
      )
    ).rows;
  }
}

