"use strict";

// Permanently remove legacy room documents while preserving all v2 personal rooms.
// MongoDB's $ne also matches documents where systemVersion is missing.
async function deleteLegacyRooms(Room) {
  const result = await Room.deleteMany({ systemVersion: { $ne: 2 } });
  return { deleted: Number(result.deletedCount || 0) };
}

module.exports = { deleteLegacyRooms };
