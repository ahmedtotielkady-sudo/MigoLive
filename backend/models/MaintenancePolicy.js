"use strict";
const mongoose = require("mongoose");

const MaintenancePolicySchema = new mongoose.Schema({
  _id: { type: String, default: "global" },
  enabled: { type: Boolean, default: false },
  startsAt: { type: Date, default: null },
  endsAt: { type: Date, default: null },
  message: { type: String, default: "التطبيق متوقف مؤقتًا للصيانة. سنعود للعمل قريبًا.", maxlength: 500 },
  updatedAt: { type: Date, default: Date.now },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }
}, { timestamps: false, versionKey: false });

module.exports = mongoose.models.MaintenancePolicy ||
  mongoose.model("MaintenancePolicy", MaintenancePolicySchema);
