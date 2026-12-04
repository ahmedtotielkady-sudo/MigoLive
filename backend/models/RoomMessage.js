const mongoose = require("mongoose");

const roomMessageSchema = new mongoose.Schema({
  roomCode: { type: Number, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  uid: { type: Number, required: true },
  displayName: { type: String, default: "", maxlength: 60 },
  text: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 }
}, { timestamps: true, versionKey: false });

roomMessageSchema.index({ roomCode: 1, createdAt: -1 });
module.exports = mongoose.models.RoomMessage || mongoose.model("RoomMessage", roomMessageSchema);
