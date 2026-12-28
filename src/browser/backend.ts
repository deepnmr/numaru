export type Engine = "ego" | "playwright";
export interface ElementInfo {
  ref: string;
  role: string;
  name: string;
  value?: string;
  inForm: boolean;
  tag?: string;
  visibleText?: string;
  inputType?: string;
  destination?: string;
  formMethod?: string;
}
export interface PageInfo {
  title: string;
  url: string;
  text?: string;
  elements: ElementInfo[];
}
export interface Backend {
  readonly engine: Engine;
  open(url: string): Promise<void>;
  snapshot(): Promise<PageInfo>;
  validate(ref: string): Promise<void>;
  setAccessPolicy?(policy: (url: string) => Promise<boolean>): void;
  click(ref: string): Promise<void>;
  type(ref: string, text: string): Promise<void>;
  press(ref: string, key: string): Promise<void>;
  screenshot(fullPage: boolean): Promise<Buffer>;
  render(
    html: string,
    folder: string,
    width: number,
    height: number,
  ): Promise<Buffer>;
  close(): Promise<void>;
  status(): { pid?: number; profile?: string };
}
export interface BrowserSettings {
  engine: "auto" | Engine;
  executablePath: string;
  confirmPatterns: string[];
}
