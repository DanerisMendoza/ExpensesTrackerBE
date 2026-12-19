const mongoose = require('mongoose')

/**
 * One document per user: everything the mobile app stores on the phone
 * (cards, placements, payouts, salary and bonus, settings), uploaded by its Sync button.
 * `version` goes up on every upload, so a phone can tell when another phone changed the data.
 */
const MobileSnapshotSchema = new mongoose.Schema({
    user_id: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    version: {
        type: Number,
        required: true,
        default: 0,
    },
    /** The app's database version (SQLite user_version) that made the snapshot. */
    schema: {
        type: Number,
        required: true,
    },
    /** Name of the phone that uploaded last, e.g. "Android". */
    device: {
        type: String,
        default: '',
    },
    /** { tables: { categories: [...], ... }, settings: {...}, images: [...] } */
    data: {
        type: mongoose.Schema.Types.Mixed,
        required: true,
    },
}, { timestamps: true, minimize: false });

const MobileSnapshotModel = mongoose.model("mobile_snapshots", MobileSnapshotSchema)

export { MobileSnapshotModel, MobileSnapshotSchema };
