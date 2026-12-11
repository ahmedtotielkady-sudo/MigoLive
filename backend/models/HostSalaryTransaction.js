"use strict";
const mongoose = require("mongoose");
const hostSalaryTransactionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  kind: { type: String, enum: ["earned", "withdrawn"], required: true },
  amountCents: { type: Number, required: true, min: 1 },
  coins: { type: Number, required: true, min: 0, default: 0 },
  settlementId: { type: mongoose.Schema.Types.ObjectId, ref: "AgencySettlement", default: null },
  idempotencyKey: { type: String, required: true, unique: true },
  description: { type: String, maxlength: 160, default: "" },
  createdAt: { type: Date, default: Date.now, index: true }
}, { versionKey: false });
hostSalaryTransactionSchema.index({ userId: 1, createdAt: -1 });
module.exports = mongoose.models.HostSalaryTransaction || mongoose.model("HostSalaryTransaction", hostSalaryTransactionSchema);
