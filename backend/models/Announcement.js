"use strict";
const mongoose = require("mongoose");

const announcementSchema = new mongoose.Schema({
  message: { type: String, required: true, trim: true, maxlength: 500 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), index: { expires: 0 } }
}, { timestamps: true, versionKey: false });

announcementSchema.index({ createdAt: -1 });
module.exports = mongoose.models.Announcement || mongoose.model("Announcement", announcementSchema);
