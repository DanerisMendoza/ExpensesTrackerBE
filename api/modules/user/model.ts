// schema.ts
const mongoose = require('mongoose')
const UserSchema = new mongoose.Schema({
    username: String,
    name: String,
    email: String,
    password: String,
    role: [Number], //0=> admin, 1=>enduser
    profile_pic_path: String,
    // forgot password (see passwordReset.ts)
    reset_code_hash: String,
    reset_expires: Date,
    reset_attempts: Number,
    reset_sent_at: Date,
})
const UserModel = mongoose.model("users", UserSchema)

export { UserModel, UserSchema };