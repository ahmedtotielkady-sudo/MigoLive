"use strict";
const mongoose = require("mongoose");
const hostSalaryAccountSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
  balanceCents: { type: Number, required: true, min: 0, default: 0 },
  lifetimeEarnedCents: { type: Number, required: true, min: 0, default: 0 },
  lifetimeWithdrawnCents: { type: Number, required: true, min: 0, default: 0 }
}, { timestamps: true, versionKey: false });
module.exports = mongoose.models.HostSalaryAccount || mongoose.model("HostSalaryAccount", hostSalaryAccountSchema);
