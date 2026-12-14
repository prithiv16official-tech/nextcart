import { app } from "./app";
import { expire } from "./services/orders";
const sweep = () =>
  expire().catch((e) => console.error("Reservation sweep failed", e.code));
sweep();
setInterval(sweep, 60000);
app.listen(Number(process.env.PORT || 4080), () =>
  console.log("NexCart API ready"),
);
