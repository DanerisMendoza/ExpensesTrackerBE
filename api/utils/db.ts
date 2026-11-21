require('dotenv').config();
const mongoose = require('mongoose');

// Cache the connection promise so it is reused across requests
// (and across warm invocations on Vercel serverless).
let connectionPromise: Promise<any> | null = null;

const connectDB = (): Promise<any> => {
    if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose);
    if (!connectionPromise) {
        const uri = process.env.MONGODB_URL;
        if (!uri) {
            return Promise.reject(new Error('MONGODB_URL is not set. Add it to ExpensesTrackerBE/.env (see .env.example).'));
        }
        connectionPromise = mongoose
            .connect(uri, { serverSelectionTimeoutMS: 10000 })
            .then((m: any) => {
                console.log(`MongoDB connected: ${m.connection.host}/${m.connection.name}`);
                return m;
            })
            .catch((err: Error) => {
                connectionPromise = null; // allow retry on next request
                console.error('MongoDB connection error:', err.message);
                throw err;
            });
    }
    return connectionPromise as Promise<any>;
};

export default connectDB;
