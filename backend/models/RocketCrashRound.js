"use strict";

const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  _id: { type: String, default: "global" },
  roundId: { type: String, required: true, unique: true },
  startAt: { type: Number, required: true },
  crashAt: { type: Number, required: true },
  status: { type: String, enum: ["waiting", "flying", "crashed"], default: "waiting", index: true },
  crashedAt: { type: Number, default: null }
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.RocketCrashRound || mongoose.model("RocketCrashRound", schema);
