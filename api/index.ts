// config
require('dotenv').config();
const express = require("express");
const bodyParser = require("body-parser");
const cors = require("cors");
const app = express();
const PORT = process.env.PORT || 3000;
import { Request, Response, NextFunction } from 'express';
import connectDB from './utils/db';

// modules route
import userRoute from './modules/user'
import expensesRoute from './modules/expenses'
import analyticsRoute from './modules/analytics'
import chatRoute from './modules/chat'
import mobileSyncRoute from './modules/mobileSync'

// swagger config
import swaggerUi from 'swagger-ui-express';
import loadSwaggerFiles from './utils/swagger';
const swaggerDocument = loadSwaggerFiles();
const CSS_URL = "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/4.1.0/swagger-ui.min.css";

// The mobile app uploads all of its data in one request, so allow bigger bodies
// (Vercel caps requests at 4.5 MB anyway).
app.use(express.json({ limit: '4mb' }));
app.use(bodyParser.json({ limit: '4mb' }));
app.use(
  cors({
    origin: "*",
    credentials: true, // if you are sending cookies or other credentials
  })
);

// Serve Swagger UI
app.use('/swagger', swaggerUi.serve, swaggerUi.setup(swaggerDocument, {
  customCss:
    '.swagger-ui .opblock .opblock-summary-path-description-wrapper { align-items: center; display: flex; flex-wrap: wrap; gap: 0 10px; padding: 0 10px; width: 100%; }',
  customCssUrl: CSS_URL
}));

// Web View Route
app.get('/', (req: Request, res: Response) => {
  res.send('Dockerized Node JS API based Application with (TS, Swagger and Authentication Feature). Written in Modular Structure for Collaborative Programming');
});

// API Route
const router = express.Router();
// make sure MongoDB is connected before handling any API request
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    await connectDB();
    next();
  } catch (err: any) {
    res.status(503).json({ message: 'Database unavailable', error: err.message });
  }
});
router.use(userRoute);
router.use(expensesRoute);
router.use(analyticsRoute);
router.use(chatRoute);
router.use(mobileSyncRoute);
app.use('/api', router);

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`http://localhost:${PORT}`);
  connectDB().catch(() => {}); // connect eagerly so problems show up at startup
});

export default app;