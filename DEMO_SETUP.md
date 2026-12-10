# OpenShelf demo setup

## Before the demo

1. Start the UI with a cabinet login: `cd ~/Desktop/openshelf_demo && OPENSHELF_EMAIL=<email> OPENSHELF_PIN=<pin> ./run.sh`, then open http://localhost:8090. The cabinet refuses the Live device without a login.
2. Switch to **Live device**, enter the OpenShelf address (e.g. `192.168.1.16:8000`) and press **Connect**.
3. Press **Sync layout**. This saves the machine's layout and consumables so Claude can update the machine layout.
4. Load in consumables (**Store** tab), so that **every shelf is stocked** (the counter shows e.g. 12/12):
   - Plates
   - Tip boxes
   - Bottles (*Something else…*, custom size)
5. Press **Sync layout** again.

## Demo

1. Open the UI.
2. Load something in: **Store** tab → **Store** → put it in the input box.
3. Take something out: **Inventory** tab → tick it → **Retrieve**.
