const mongoose = require("mongoose");
const walletTransactionSchema = new mongoose.Schema({
  from: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  to: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  amount: { type: Number, required: true, min: 1 },
  type: { type: String, enum: ["transfer", "gift", "admin_adjustment", "admin_deduction", "game_bet", "game_reward", "agency_charge", "salary_withdrawal"], required: true },
  description: { type: String, maxlength: 160, default: "" },
  idempotencyKey: { type: String, unique: true, sparse: true },
  requestHash: { type: String, default: "", maxlength: 64 },
  actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  actorName: { type: String, default: "", maxlength: 80 },
  targetName: { type: String, default: "", maxlength: 80 },
  beforeBalance: { type: Number, min: 0, default: null },
  afterBalance: { type: Number, min: 0, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
}, { versionKey: false });
module.exports = mongoose.models.WalletTransaction || mongoose.model("WalletTransaction", walletTransactionSchema);
