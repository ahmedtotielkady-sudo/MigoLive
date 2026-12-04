"use strict";
const mongoose = require("mongoose");

const GameIssueReportSchema = new mongoose.Schema({
  gameId: { type: String, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  roundId: { type: String, default: "" },
  category: { type: String, enum: ["crash", "result", "wallet", "performance", "display", "other"], default: "other" },
  severity: { type: String, enum: ["low", "medium", "high", "critical"], default: "medium" },
  message: { type: String, required: true, maxlength: 1000 },
  appVersion: { type: String, default: "", maxlength: 40 },
  device: { type: String, default: "", maxlength: 120 },
  status: { type: String, enum: ["open", "investigating", "resolved", "ignored"], default: "open", index: true },
  ownerNote: { type: String, default: "", maxlength: 500 },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  reviewedAt: { type: Date, default: null }
}, { timestamps: true, versionKey: false });

GameIssueReportSchema.index({ createdAt: -1 });
module.exports = mongoose.models.GameIssueReport || mongoose.model("GameIssueReport", GameIssueReportSchema);
