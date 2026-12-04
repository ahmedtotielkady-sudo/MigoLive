const mongoose = require("mongoose");

const roomSchema = new mongoose.Schema({
  roomCode: { type: Number, required: true, unique: true, index: true },
  systemVersion: { type: Number, enum: [1, 2], default: 2, index: true },
  legacyRoomCode: { type: Number, default: null },
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 50 },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  hostUser: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  description: { type: String, default: "", maxlength: 240 },
  isPrivate: { type: Boolean, default: false },
  passwordHash: { type: String, default: "" },
  capacity: { type: Number, default: 25, min: 2, max: 25 },
  micCapacity: { type: Number, default: 24, min: 1, max: 24 },
  settings: { type: mongoose.Schema.Types.Mixed, default: {} },
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  speakerSeats: [{
    seat: { type: Number, required: true, min: 1, max: 24 },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
  }],
  status: { type: String, enum: ["open", "closed"], default: "open", index: true }
}, { timestamps: true, versionKey: false });

roomSchema.index({ status: 1, systemVersion: 1, updatedAt: -1 });
roomSchema.index({ owner: 1, systemVersion: 1 }, {
  unique: true,
  partialFilterExpression: { systemVersion: 2 }
});
module.exports = mongoose.models.Room || mongoose.model("Room", roomSchema);
