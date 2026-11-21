// schema.ts
const mongoose = require('mongoose')

const ExpensesSchema = new mongoose.Schema({
    user_id: {
        type: String,
        required: true, 
    },
    title: {
        type: String,
        required: true, 
        trim: true, 
    },
    spent_at: {
        type: Date,
        default: Date.now, 
    },
    amount: {
        type: Number,
        required: true,
        min: [0, 'Amount cannot be negative'], 
    },
}, { timestamps: true });

const ExpensesModel = mongoose.model("expenses", ExpensesSchema)

export { ExpensesModel, ExpensesSchema };