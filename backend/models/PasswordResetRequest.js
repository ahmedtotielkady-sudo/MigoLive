const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  uid: { type: Number, required: true, index: true },
  username: { type: String, required: true },
  displayName: { type: String, required: true },
  status: { type: String, enum: ["pending", "approved", "processing", "rejected", "completed", "expired"], default: "pending", index: true },
  requestKeyHash: { type: String, required: true, select: false },
  resetTokenHash: { type: String, required: true, select: false },
  requestedAt: { type: Date, default: Date.now, index: true },
  approvedAt: { type: Date, default: null },
  rejectedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true, index: true },
  usedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }
}, { versionKey: false });
schema.index({ userId: 1, status: 1 });
module.exports = mongoose.models.PasswordResetRequest || mongoose.model("PasswordResetRequest", schema);
