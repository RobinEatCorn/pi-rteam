export declare const MIN_NODE_VERSION: {
    readonly major: 20;
    readonly minor: 0;
    readonly patch: 0;
};
export declare const MIN_PI_VERSION: {
    readonly major: 1;
    readonly minor: 7;
    readonly patch: 0;
};
export type DoctorStatus = "ok" | "warning" | "error" | "skip";
export interface Semver {
    major: number;
    minor: number;
    patch: number;
}
export interface DoctorCheck {
    id: string;
    label: string;
    status: DoctorStatus;
    message: string;
    hint?: string;
    details?: Record<string, string | number | boolean | null>;
}
export interface DoctorSummary {
    ok: number;
    warnings: number;
    errors: number;
    skipped: number;
}
export interface DoctorReport {
    ok: boolean;
    cwd: string;
    packageRoot: string;
    globalAgentDir: string;
    checks: DoctorCheck[];
    summary: DoctorSummary;
}
export interface DoctorOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    /** Override the global agent directory that contains auth.json/models.json. */
    globalAgentDir?: string;
    /** Override the package root; mainly for tests and embedding. */
    packageRoot?: string;
    /** Override the reported Node.js version; mainly for tests. */
    nodeVersion?: string;
    /** Timeout for the `pi --version` probe. */
    piVersionTimeoutMs?: number;
}
export declare function parseSemver(text: string): Semver | undefined;
export declare function compareSemver(left: Semver, right: Semver): number;
export declare function runDoctor(options?: DoctorOptions): DoctorReport;
//# sourceMappingURL=doctor.d.ts.map