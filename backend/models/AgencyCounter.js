"use strict";
const mongoose = require("mongoose");

const agencyCounterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, min: 999 }
}, { versionKey: false, collection: "agencycounters" });

module.exports = mongoose.models.AgencyCounter ||
  mongoose.model("AgencyCounter", agencyCounterSchema);
