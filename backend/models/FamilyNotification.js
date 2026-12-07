"use strict";
const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  family: { type: mongoose.Schema.Types.ObjectId, ref: "Family", default: null },
  type: { type: String, enum: ["join_request", "request_accepted", "request_rejected"], required: true },
  title: { type: String, required: true, maxlength: 100 },
  message: { type: String, required: true, maxlength: 240 },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  readAt: { type: Date, default: null, index: true }
}, { timestamps: true, versionKey: false });
schema.index({ user: 1, createdAt: -1 });
module.exports = mongoose.models.FamilyNotification || mongoose.model("FamilyNotification", schema);
