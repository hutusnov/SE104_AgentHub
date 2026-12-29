ALTER TABLE "Payment" ADD COLUMN "requestId" UUID;
CREATE UNIQUE INDEX "Payment_requestId_key" ON "Payment"("requestId");
ALTER TABLE "PurchaseReceipt" ADD COLUMN "requestId" UUID;
CREATE UNIQUE INDEX "PurchaseReceipt_requestId_key" ON "PurchaseReceipt"("requestId");
