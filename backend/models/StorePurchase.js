"use strict";
const mongoose = require("mongoose");
const StorePurchaseSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  itemId: { type: String, required: true },
  itemName: { type: String, required: true },
  price: { type: Number, required: true, min: 1 },
  durationDays: { type: Number, min: 1, default: null },
  expiresAt: { type: Date, default: null, index: true },
  activated: { type: Boolean, default: true },
  activatedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });
StorePurchaseSchema.index({ userId: 1, itemId: 1 }, { unique: true });
StorePurchaseSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.StorePurchase || mongoose.model("StorePurchase", StorePurchaseSchema);
