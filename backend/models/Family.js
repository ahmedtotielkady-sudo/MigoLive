"use strict";
const mongoose = require("mongoose");

const familySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 32 },
  description: { type: String, trim: true, maxlength: 240, default: "" },
  image: { type: String, trim: true, maxlength: 500, default: "" },
  leader: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
  requests: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    createdAt: { type: Date, default: Date.now }
  }]
}, { timestamps: true, versionKey: false });

familySchema.index({ name: "text", description: "text" });
familySchema.index({ createdAt: -1 });
module.exports = mongoose.models.Family || mongoose.model("Family", familySchema);
