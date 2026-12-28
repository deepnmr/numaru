// Runs one file search in a thread of its own, so that a costly pattern can be stopped from outside.
import { parentPort, workerData } from "node:worker_threads";
import { scan, type ScanRequest } from "./workspace.ts";

scan(workerData as ScanRequest, (line) => parentPort?.postMessage({ line }));
parentPort?.postMessage({ end: true });
