export interface PathGuardOptions {
    workspaceRoot?: string;
    companyDir?: string;
    cwd?: string;
    /**
     * True when the calling employee has the `manage` permission.
     *
     * `.rteam/` then behaves like any other directory for `write`/`edit` (the
     * caller is allowed to administer the company), and the best-effort bash
     * heuristic is skipped as well — it only exists to protect `.rteam/` from
     * employees that may not change it. Nothing outside `.rteam/` changes: the
     * guard never restricted those paths, and the manage allowance is not a
     * sandbox escape hatch (paths are still resolved through `realResolve`, so a
     * symlink or `..` is classified by its real target).
     */
    allowCompanyWrite?: boolean;
}
export interface ToolCallBlock {
    block: true;
    reason: string;
}
/**
 * Resolve a possibly non-existent path through the nearest existing ancestor.
 * This defeats symlink bypasses such as workspace/company-link -> .rteam.
 */
export declare function realResolve(targetPath: string, cwd?: string): string;
export declare function isInsidePath(parent: string, child: string): boolean;
export declare function isProtectedCompanyPath(targetPath: string, options?: PathGuardOptions): boolean;
export declare function protectedPathReason(toolName: string, targetPath: string): string;
/**
 * Hook helper for write/edit. bash is covered separately by a best-effort
 * heuristic in checkProtectedBash; neither is a security boundary.
 */
export declare function checkProtectedWrite(toolName: string, input: unknown, options?: PathGuardOptions): ToolCallBlock | undefined;
/**
 * Heuristic bash guard. It blocks only commands that both mention .rteam and
 * look like a direct write/mutation. This is intentionally conservative about
 * false positives, not a security boundary.
 */
export declare function checkProtectedBash(input: unknown, options?: PathGuardOptions): ToolCallBlock | undefined;
/** Path guard entry point used by the rteam-agent extension. */
export declare function checkProtectedToolCall(toolName: string, input: unknown, options?: PathGuardOptions): ToolCallBlock | undefined;
export declare function assertNotProtectedPath(toolName: string, targetPath: string, options?: PathGuardOptions): void;
//# sourceMappingURL=guard.d.ts.map