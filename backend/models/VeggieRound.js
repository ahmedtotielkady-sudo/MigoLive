"use strict";
const mongoose=require("mongoose");
const schema=new mongoose.Schema({
  roundNumber:{type:Number,required:true,unique:true},
  outcome:{type:mongoose.Schema.Types.Mixed,required:true},
  createdAt:{type:Date,default:Date.now}
},{versionKey:false});
module.exports=mongoose.models.VeggieRound||mongoose.model("VeggieRound",schema);
