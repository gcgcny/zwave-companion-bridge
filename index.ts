import WebSocket from "ws";
import { readFileSync } from "fs";
import yaml from "js-yaml";

// Load configuration
interface Config {
    scene_controller_node_ids: number[];
    button_state_map: Record<string, string>;
    state_companion_map: Record<string, string>;
    zwave_websocket_url: string;
    companion_url: string;
}

const configFile = readFileSync("./config.yml", "utf8");
const config = yaml.load(configFile) as Config;

// Extract configuration values
const ZWAVE_WS = config.zwave_websocket_url;
const COMPANION_URL = config.companion_url;
const SCENE_CONTROLLER_NODE_IDS = new Set(config.scene_controller_node_ids);

// Build scene map from configuration
// Maps "buttonValue" to "page/row/col" string
const SCENE_MAP: Record<string, string> = {};

for (const [buttonValue, state] of Object.entries(config.button_state_map)) {
    const companionLocation = config.state_companion_map[state];
    if (companionLocation) {
        SCENE_MAP[buttonValue] = companionLocation;
    }
}

// Parse CLI arguments
const args = process.argv.slice(2);
const verbose = args.includes('--verbose') || args.includes('-v');

let messageId = 1;

function connect() {
    const ws = new WebSocket(ZWAVE_WS);

    ws.on("open", () => {
        console.log(`Connected to Z-Wave Server ${ZWAVE_WS}`);
    });

    ws.on("message", (data: Buffer) => {
        const message = JSON.parse(data.toString());
        
        if (message.type === "version") {
            if (verbose) console.log(`Z-Wave Server version: ${message.serverVersion}, Driver: ${message.driverVersion}`);
            
            // Send initialize command
            ws.send(JSON.stringify({
                messageId: String(messageId++),
                command: "initialize",
                schemaVersion: message.maxSchemaVersion || 0
            }));
            
            // Send start_listening command
            ws.send(JSON.stringify({
                messageId: String(messageId++),
                command: "start_listening"
            }));
        } else if (message.type === "result" && message.success) {
            if (message.result?.state) {
                if (verbose) console.log(`Received initial state with ${message.result.state.nodes?.length || 0} nodes`);
            }
        } else if (message.type === "event") {
            const event = message.event;
            
            // Listen for value notification events from nodes
            if (event.source === "node" && event.event === "value notification") {
                if (verbose) console.log(message);

                // Extract node ID and scene/value from the event
                const nodeId = event.nodeId;
                const scene = event.args?.propertyKey;
                
                // Only handle events from configured scene controller nodes
                if (nodeId !== undefined && scene !== undefined && SCENE_CONTROLLER_NODE_IDS.has(nodeId)) {
                    handleScene(nodeId, scene);
                }
            }
        }
    });

    ws.on("error", (error: Error) => {
        console.error("Z-Wave WebSocket error:", error);
    });

    ws.on("close", () => {
        console.log("Connection to Z-Wave Server closed. Reconnecting in 5 seconds...");
        setTimeout(() => {
            console.log("Attempting to reconnect...");
            connect();
        }, 5000);
    });
}

connect();
console.log("Z-Wave Companion Bridge running. Press Ctrl+C to exit.");

async function handleScene(nodeId: number, sceneId: string) {
    const target = SCENE_MAP[sceneId];

    if (target) {
        try {
            // Trigger Companion Button
            const url = `${COMPANION_URL}/api/location/${target}/press`;
            const response = await fetch(url, {
                method: "POST"
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            if (verbose) console.log(`Triggered location ${target}`);
        } catch (e) {
            console.error("Failed to hit Companion API", e instanceof Error ? e.message : String(e));
        }
    }
}
