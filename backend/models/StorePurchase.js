"use strict";
const mongoose = require("mongoose");
const StorePurchaseSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  itemId: { type: String, required: true },
  itemName: { type: String, required: true },
  price: { type: Number, required: true, min: 1 },\n  durationDays: { type: Number, enum: [1, 3, 15, 30], default: 30 },\n  expiresAt: { type: Date, default: null, index: true },\n  activated: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });
StorePurchaseSchema.index({ userId: 1, itemId: 1 }, { unique: true });
module.exports = mongoose.models.StorePurchase || mongoose.model("StorePurchase", StorePurchaseSchema);
