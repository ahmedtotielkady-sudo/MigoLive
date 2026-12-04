"use strict";

// Archive each legacy room exactly once. legacyRoomCode:null matches both
// explicit null and missing fields, but excludes documents already migrated.
async function archiveLegacyRooms(Room) {
  const legacyRooms = await Room.find({
    systemVersion: { $ne: 2 },
    legacyRoomCode: null
  }).select("_id roomCode").sort({ _id: 1 }).lean();

  if (!legacyRooms.length) return { archived: 0 };

  const lowestArchivedCode = await Room.findOne({ roomCode: { $lt: 0 } })
    .select("roomCode").sort({ roomCode: 1 }).lean();
  let archivedCode = lowestArchivedCode
    ? Number(lowestArchivedCode.roomCode) - 1
    : -1;
  let archived = 0;

  for (const legacyRoom of legacyRooms) {
    const result = await Room.updateOne(
      {
        _id: legacyRoom._id,
        systemVersion: { $ne: 2 },
        legacyRoomCode: null
      },
      {
        $set: {
          legacyRoomCode: legacyRoom.roomCode,
          roomCode: archivedCode,
          status: "closed",
          systemVersion: 1
        }
      }
    );
    if (result.modifiedCount === 1) archived += 1;
    archivedCode -= 1;
  }
  return { archived };
}

module.exports = { archiveLegacyRooms };
