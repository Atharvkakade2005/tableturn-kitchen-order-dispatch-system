import express from "express";

const app = express();
const PORT = process.env.PORT || 5000;

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    service: "tableturn-backend",
  });
});

app.listen(PORT, () => {
  console.log(`TableTurn backend running on port ${PORT}`);
});