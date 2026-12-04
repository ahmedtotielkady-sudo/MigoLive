"use strict";

// Delete only the four legacy rooms explicitly identified by the owner.
// Match the roomCode shown in the app; do not touch users, wallets, or other rooms.
const SELECTED_LEGACY_ROOM_CODES = Object.freeze([200001, 200002, 200003, 200004]);

async function deleteLegacyRooms(Room) {
  const result = await Room.deleteMany({
    roomCode: { $in: SELECTED_LEGACY_ROOM_CODES }
  });
  return { deleted: Number(result.deletedCount || 0) };
}

module.exports = { deleteLegacyRooms, SELECTED_LEGACY_ROOM_CODES };
