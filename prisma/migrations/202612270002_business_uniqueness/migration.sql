-- Abort on conflicting legacy data. Never delete or merge historical documents.
BEGIN;
CREATE FUNCTION agenthub_key(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(normalize($1, NFC), '[[:space:]]+', ' ', 'g')) COLLATE "pg_unicode_fast")
$$;

CREATE FUNCTION agenthub_phone(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT regexp_replace(regexp_replace($1, '[^0-9+]', '', 'g'), '^[+]84', '0')
$$;

CREATE UNIQUE INDEX "Dealer_identity" ON "Dealer"
  (agenthub_key(name), agenthub_phone(phone), agenthub_key(address));
CREATE UNIQUE INDEX "User_one_dealer" ON "User" ("dealerId") WHERE role = 'DEALER';
CREATE UNIQUE INDEX "User_email_normalized" ON "User" (agenthub_key(email));
CREATE UNIQUE INDEX "Sku_product_unit" ON "Sku" ("productId", agenthub_key(unit));
CREATE UNIQUE INDEX "StockReservation_active" ON "StockReservation" ("orderItemId") WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX "DebtLedger_document" ON "DebtLedger" ("referenceType", "referenceId", "transactionType")
  WHERE "referenceId" IS NOT NULL;
CREATE UNIQUE INDEX "Dealer_code_normalized" ON "Dealer" (agenthub_key("code"));
CREATE UNIQUE INDEX "District_code_normalized" ON "District" (agenthub_key("code"));
CREATE UNIQUE INDEX "Category_code_normalized" ON "Category" (agenthub_key("code"));
CREATE UNIQUE INDEX "Product_code_normalized" ON "Product" (agenthub_key("code"));
CREATE UNIQUE INDEX "Sku_code_normalized" ON "Sku" (agenthub_key("code"));
CREATE UNIQUE INDEX "UnitOfMeasure_code_normalized" ON "UnitOfMeasure" (agenthub_key("code"));
CREATE UNIQUE INDEX "Promotion_code_normalized" ON "Promotion" (agenthub_key("code"));
CREATE UNIQUE INDEX "Warehouse_code_normalized" ON "Warehouse" (agenthub_key("code"));
CREATE UNIQUE INDEX "BusinessRule_code_normalized" ON "BusinessRule" (agenthub_key("code"));
CREATE UNIQUE INDEX "District_name_normalized" ON "District" (agenthub_key("name"));
CREATE UNIQUE INDEX "DealerTier_name_normalized" ON "DealerTier" (agenthub_key("name"));
CREATE UNIQUE INDEX "Category_name_normalized" ON "Category" (agenthub_key("name"));
CREATE UNIQUE INDEX "UnitOfMeasure_name_normalized" ON "UnitOfMeasure" (agenthub_key("name"));
CREATE UNIQUE INDEX "Invoice_invoiceNumber_normalized" ON "Invoice" (agenthub_key("invoiceNumber"));
CREATE UNIQUE INDEX "PurchaseReceipt_receiptNumber_normalized" ON "PurchaseReceipt" (agenthub_key("receiptNumber"));
CREATE UNIQUE INDEX "Payment_receiptNumber_normalized" ON "Payment" (agenthub_key("receiptNumber"));
CREATE UNIQUE INDEX "Shipment_shipmentNumber_normalized" ON "Shipment" (agenthub_key("shipmentNumber"));
CREATE UNIQUE INDEX "Return_returnNumber_normalized" ON "Return" (agenthub_key("returnNumber"));
CREATE UNIQUE INDEX "SalesOrder_orderNumber_normalized" ON "SalesOrder" (agenthub_key("orderNumber"));
CREATE UNIQUE INDEX "PurchaseReceiptLine_purchaseReceiptId_skuId_key" ON "PurchaseReceiptLine" ("purchaseReceiptId", "skuId");
CREATE UNIQUE INDEX "OrderItem_salesOrderId_skuId_key" ON "OrderItem" ("salesOrderId", "skuId");
CREATE UNIQUE INDEX "SalesReturnItem_returnId_orderItemId_key" ON "SalesReturnItem" ("returnId", "orderItemId");
CREATE UNIQUE INDEX "PaymentInvoiceAllocation_paymentId_invoiceId_key" ON "PaymentInvoiceAllocation" ("paymentId", "invoiceId");
CREATE UNIQUE INDEX "Shipment_salesOrderId_key" ON "Shipment" ("salesOrderId");


-- Half-open intervals: a replacement price can start exactly when the old one ends.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
ALTER TABLE "Pricing" ADD CONSTRAINT "Pricing_no_overlap"
  EXCLUDE USING gist ("skuId" public.gist_text_ops WITH =,
    tsrange("effectiveFrom", "effectiveTo", '[)') WITH &&);
COMMIT;
