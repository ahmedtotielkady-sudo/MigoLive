const mongoose = require("mongoose");
const storePurchaseSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  itemId: { type: String, required: true, index: true },
  itemName: { type: String, required: true, maxlength: 50 },
  category: { type: String, enum: ["frame", "entry", "decoration"], required: true },
  price: { type: Number, required: true, min: 1 },
  idempotencyKey: { type: String, required: true, unique: true },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false });
storePurchaseSchema.index({ userId: 1, itemId: 1 }, { unique: true });
module.exports = mongoose.models.StorePurchase || mongoose.model("StorePurchase", storePurchaseSchema);
