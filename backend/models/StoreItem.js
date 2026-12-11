const mongoose = require("mongoose");
const storeItemSchema = new mongoose.Schema({
  itemId: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
  name: { type: String, required: true, trim: true, maxlength: 50 },
  category: { type: String, enum: ["frame", "entry", "decoration"], required: true, index: true },
  price: { type: Number, required: true, min: 1, max: 100000000 },
  icon: { type: String, default: "✨", maxlength: 16 },
  assetUrl: { type: String, default: "", maxlength: 500000 },
  description: { type: String, default: "", maxlength: 180 },
  active: { type: Boolean, default: true, index: true },
  sortOrder: { type: Number, default: 0 }
}, { timestamps: true, versionKey: false });
module.exports = mongoose.models.StoreItem || mongoose.model("StoreItem", storeItemSchema);
