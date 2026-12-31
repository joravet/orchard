/**
 * Messages from the page. Only Orchard's own window, showing music.apple.com
 * itself (not a frame inside it), is answered.
 */
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { isMusicPage } from "./pageRules";

let page: WebContents | null = null;
export const answerOnly = (contents: WebContents): void => void (page = contents);

function trusted(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return !!page && e.sender === page && !!e.senderFrame && !e.senderFrame.parent && isMusicPage(e.senderFrame.url);
}

// (The arguments come from the page: each handler checks its own.)
type Args = any[];

export function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: Args) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error("Not allowed");
    return fn(e, ...args);
  });
}

export function listen(channel: string, fn: (e: IpcMainEvent, ...args: Args) => void): void {
  ipcMain.on(channel, (e, ...args) => {
    if (trusted(e)) fn(e, ...args);
    else e.returnValue = null; // (a page waiting for an answer would hang without one)
  });
}
