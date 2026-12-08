const mongoose = require("mongoose");

const passwordRecoveryRequestSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  uid: { type: Number, required: true, index: true },
  challengeHash: { type: String, required: true, unique: true, select: false },
  status: { type: String, enum: ["pending", "approved", "rejected", "completed", "expired"], default: "pending", index: true },
  requestedAt: { type: Date, default: Date.now, index: true },
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  expiresAt: { type: Date, default: null, index: true },
  completedAt: { type: Date, default: null }
}, { timestamps: true, versionKey: false });

passwordRecoveryRequestSchema.index({ userId:  1, status: 1 });
passwordRecoveryRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60, partialFilterExpression: { status: { $in: ["rejected", "completed", "expired"] } } });

module.exports = mongoose.models.PasswordRecoveryRequest || mongoose.model("PasswordRecoveryRequest", passwordRecoveryRequestSchema);
