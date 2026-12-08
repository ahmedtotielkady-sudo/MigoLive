const mongoose = require("mongoose");

const roomActivitySchema = new mongoose.Schema({
  roomCode: { type: Number, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  socketId: { type: String, required: true },
  uid: { type: Number, required: true },
  displayName: { type: String, default: "" },
  isHost: { type: Boolean, default: false, index: true },
  startedAt: { type: Date, required: true, index: true },
  lastHeartbeatAt: { type: Date, required: true },
  endedAt: { type: Date, default: null, index: true }
}, { timestamps: true, versionKey: false });

roomActivitySchema.index({ socketId: 1, roomCode: 1 }, { unique: true });
roomActivitySchema.index({ userId: 1, isHost: 1, startedAt: 1, endedAt: 1 });
roomActivitySchema.index({ roomCode: 1, startedAt: -1 });

module.exports = mongoose.models.RoomActivity || mongoose.model("RoomActivity", roomActivitySchema);
