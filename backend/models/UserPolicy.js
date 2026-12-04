"use strict";
const mongoose = require("mongoose");
const userPolicySchema = new mongoose.Schema({
  _id: { type: String, default: "global" },
  registrationEnabled: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });
module.exports = mongoose.models.UserPolicy || mongoose.model("UserPolicy", userPolicySchema);
