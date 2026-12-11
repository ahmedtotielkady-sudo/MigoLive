"use strict";
const mongoose = require("mongoose");

const agencySettlementSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: "Agency", required: true, index: true },
  period: { type: String, enum: ["weekly", "monthly"], required: true },
  periodStart: { type: Date, required: true },
  periodEnd: { type: Date, required: true },
  settledAt: { type: Date, required: true, default: Date.now },
  settledBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  hostCount: { type: Number, required: true, min: 0 },
  giftCoins: { type: Number, required: true, min: 0 },
  giftCount: { type: Number, required: true, min: 0 },
  hostBreakdown: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    uid: Number, name: String, giftCoins: Number, giftCount: Number,
    targetCoins: { type: Number, min: 0, default: 0 },
    salaryUsd: { type: Number, min: 0, default: 0 },
    agencySalaryUsd: { type: Number, min: 0, default: 0 }
  }]
}, { timestamps: true, versionKey: false });

agencySettlementSchema.index({ agencyId: 1, period: 1, periodStart: 1 }, { unique: true });
agencySettlementSchema.index({ agencyId: 1, settledAt: -1 });
module.exports = mongoose.models.AgencySettlement || mongoose.model("AgencySettlement", agencySettlementSchema);
