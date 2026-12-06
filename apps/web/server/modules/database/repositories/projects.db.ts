import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { getConnection } from '@/modules/database/connection.js';
import { appConfigDb } from '@/modules/database/repositories/app-config.js';
import type { CreateProjectPathResult, ProjectRepositoryRow } from '@/shared/types.js';
import { normalizeProjectPath } from '@/shared/utils.js';

function normalizeProjectDisplayName(projectPath: string, customProjectName: string | null): string {
    const trimmedCustomName = typeof customProjectName === 'string' ? customProjectName.trim() : '';
    if (trimmedCustomName.length > 0) {
        return trimmedCustomName;
    }

    const directoryName = path.basename(projectPath);
    return directoryName || projectPath;
}

/**
 * naru (2026-11-27): a star keeps the time it was first set (setting it again
 * leaves the time alone); taking it off clears the time. Bound as
 * `(isStarred, now)` after the `isStarred` value itself.
 */
const STARRED_AT_UPDATE = 'starred_at = CASE WHEN ? = 1 THEN COALESCE(starred_at, ?) ELSE NULL END';

const PROJECT_COLUMNS = 'project_id, project_path, custom_project_name, isStarred, isArchived, isRegistered, section, sort_order, icon, color, autoCompleteCards, starred_at';

/**
 * naru (M3): 'registered' (default) shows only projects the user added;
 * 'all' is stock CloudCLI, where every folder a session ran in shows up.
 */
export function readProjectDiscovery(): 'registered' | 'all' {
    try {
        return appConfigDb.get('projectDiscovery') === 'all' ? 'all' : 'registered';
    } catch {
        return 'registered';
    }
}

/** SQL condition that keeps a project row visible under the discovery setting. */
export function registeredProjectClause(alias = 'projects'): string {
    return readProjectDiscovery() === 'all' ? '1 = 1' : `${alias}.isRegistered = 1`;
}

export const projectsDb = {
    /**
     * naru: the row a session needs (sessions.project_path references it),
     * created quietly when a session is indexed. Never registers the project
     * and never un-archives it — the stock upsert did, so archived projects
     * came back whenever a session there was indexed.
     */
    ensureProjectRow(projectPath: string): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            INSERT INTO projects (project_id, project_path, custom_project_name, isArchived, isRegistered)
            VALUES (?, ?, ?, 0, 0)
            ON CONFLICT(project_path) DO NOTHING
        `).run(randomUUID(), normalizedProjectPath, normalizeProjectDisplayName(normalizedProjectPath, null));
    },

    /**
     * naru: the user adds a project (wizard, agent API). A folder already
     * known from its sessions is registered in place (no 409), and an
     * archived one comes back; only an already registered, active project is
     * a conflict.
     */
    registerProject(projectPath: string, customProjectName: string | null = null): CreateProjectPathResult {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const normalizedProjectName = normalizeProjectDisplayName(normalizedProjectPath, customProjectName);
        const existing = projectsDb.getProjectPath(normalizedProjectPath);
        if (existing && Number(existing.isRegistered) === 1 && Number(existing.isArchived) === 0) {
            return { outcome: 'active_conflict', project: existing };
        }
        if (existing) {
            const row = db.prepare(`
                UPDATE projects
                SET isRegistered = 1, isArchived = 0, autoCompleteCards = 1,
                    custom_project_name = COALESCE(?, custom_project_name)
                WHERE project_path = ?
                RETURNING ${PROJECT_COLUMNS}
            `).get(customProjectName ? normalizedProjectName : null, normalizedProjectPath) as ProjectRepositoryRow;
            return { outcome: Number(existing.isArchived) === 1 ? 'reactivated_archived' : 'created', project: row };
        }
        const row = db.prepare(`
            INSERT INTO projects (project_id, project_path, custom_project_name, isArchived, isRegistered, autoCompleteCards)
            VALUES (?, ?, ?, 0, 1, 1)
            RETURNING ${PROJECT_COLUMNS}
        `).get(randomUUID(), normalizedProjectPath, normalizedProjectName) as ProjectRepositoryRow;
        return { outcome: 'created', project: row };
    },

    /** Folders seen because a session ran there but never added by the user (wizard "discovered" tab). */
    getDiscoveredProjects(): ProjectRepositoryRow[] {
        const db = getConnection();
        return db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE isRegistered = 0 AND isArchived = 0
            ORDER BY project_path
        `).all() as ProjectRepositoryRow[];
    },

    /** naru (M3): sidebar section, order, icon and colour. `undefined` leaves a field as is, `null` clears it. */
    updateProjectDisplayById(projectId: string, patch: { section?: string | null; sortOrder?: number | null; icon?: string | null; color?: string | null; autoCompleteCards?: boolean }): ProjectRepositoryRow | null {
        const db = getConnection();
        const current = projectsDb.getProjectById(projectId);
        if (!current) {
            return null;
        }
        const pick = <T>(value: T | undefined, fallback: T) => (value === undefined ? fallback : value);
        return db.prepare(`
            UPDATE projects SET section = ?, sort_order = ?, icon = ?, color = ?, autoCompleteCards = ?
            WHERE project_id = ?
            RETURNING ${PROJECT_COLUMNS}
        `).get(
            pick(patch.section, current.section ?? null),
            pick(patch.sortOrder, current.sort_order ?? null),
            pick(patch.icon, current.icon ?? null),
            pick(patch.color, current.color ?? null),
            patch.autoCompleteCards === undefined ? Number(current.autoCompleteCards ?? 0) : (patch.autoCompleteCards ? 1 : 0),
            projectId,
        ) as ProjectRepositoryRow;
    },

    /** Kept for callers that mean "the user added this project": now registers it. */
    createProjectPath(projectPath: string, customProjectName: string | null = null): CreateProjectPathResult {
        return projectsDb.registerProject(projectPath, customProjectName);
    },

    /** The stock upsert, kept unused for reference: it un-archived on conflict. */
    legacyCreateProjectPath(projectPath: string, customProjectName: string | null = null): CreateProjectPathResult {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const normalizedProjectName = normalizeProjectDisplayName(normalizedProjectPath, customProjectName);
        const attemptedId = randomUUID();
        const row = db.prepare(`
        INSERT INTO projects (project_id, project_path, custom_project_name, isArchived)
            VALUES (?, ?, ?, 0)
            ON CONFLICT(project_path) DO UPDATE SET
            isArchived = 0
            WHERE projects.isArchived = 1
            RETURNING ${PROJECT_COLUMNS}
        `).get(attemptedId, normalizedProjectPath, normalizedProjectName) as ProjectRepositoryRow | undefined;

        if (row) {
            return {
                outcome: row.project_id === attemptedId ? 'created' : 'reactivated_archived',
                project: row,
            };
        }

        const existingProject = projectsDb.getProjectPath(normalizedProjectPath);
        return {
            outcome: 'active_conflict',
            project: existingProject,
        };
    },

    getProjectPath(projectPath: string): ProjectRepositoryRow | null {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const row = db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE project_path = ?
        `).get(normalizedProjectPath) as ProjectRepositoryRow | undefined;

        return row ?? null;
    },

    getProjectById(projectId: string): ProjectRepositoryRow | null {
        const db = getConnection();
        const row = db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE project_id = ?
        `).get(projectId) as ProjectRepositoryRow | undefined;

        return row ?? null;
    },

    /**
     * Resolve the absolute project directory from a database project_id.
     *
     * This is the canonical lookup used after the projectName → projectId migration:
     * API routes receive the DB-assigned `projectId` and must resolve the real folder
     * path through this helper before touching the filesystem. Returns `null` when the
     * project row does not exist so callers can respond with a 404.
     */
    getProjectPathById(projectId: string): string | null {
        const db = getConnection();
        const row = db.prepare(`
            SELECT project_path
            FROM projects
            WHERE project_id = ?
        `).get(projectId) as Pick<ProjectRepositoryRow, 'project_path'> | undefined;

        return row?.project_path ?? null;
    },

    getProjectPaths(): ProjectRepositoryRow[] {
        const db = getConnection();
        return db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE isArchived = 0 AND ${registeredProjectClause()}
        `).all() as ProjectRepositoryRow[];
    },

    /**
     * Archived rows are queried separately so archive-focused UIs can present
     * hidden workspaces without reintroducing them into the active sidebar list.
     */
    getArchivedProjectPaths(): ProjectRepositoryRow[] {
        const db = getConnection();
        return db.prepare(`
            SELECT ${PROJECT_COLUMNS}
            FROM projects
            WHERE isArchived = 1
        `).all() as ProjectRepositoryRow[];
    },

    getCustomProjectName(projectPath: string): string | null {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        const row = db.prepare(`
            SELECT custom_project_name
            FROM projects
            WHERE project_path = ?
        `).get(normalizedProjectPath) as Pick<ProjectRepositoryRow, 'custom_project_name'> | undefined;

        return row?.custom_project_name ?? null;
    },

    updateCustomProjectName(projectPath: string, customProjectName: string | null): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            INSERT INTO projects (project_id, project_path, custom_project_name)
            VALUES (?, ?, ?)
            ON CONFLICT(project_path) DO UPDATE SET custom_project_name = excluded.custom_project_name
        `).run(randomUUID(), normalizedProjectPath, customProjectName);
    },

    updateCustomProjectNameById(projectId: string, customProjectName: string | null): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET custom_project_name = ?
            WHERE project_id = ?
        `).run(customProjectName, projectId);
    },

    updateProjectIsStarred(projectPath: string, isStarred: boolean): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            UPDATE projects
            SET isStarred = ?, ${STARRED_AT_UPDATE}
            WHERE project_path = ?
        `).run(isStarred ? 1 : 0, isStarred ? 1 : 0, new Date().toISOString(), normalizedProjectPath);
    },

    updateProjectIsStarredById(projectId: string, isStarred: boolean): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET isStarred = ?, ${STARRED_AT_UPDATE}
            WHERE project_id = ?
        `).run(isStarred ? 1 : 0, isStarred ? 1 : 0, new Date().toISOString(), projectId);
    },

    updateProjectIsArchived(projectPath: string, isArchived: boolean): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            UPDATE projects
            SET isArchived = ?
            WHERE project_path = ?
        `).run(isArchived ? 1 : 0, normalizedProjectPath);
    },

    updateProjectIsArchivedById(projectId: string, isArchived: boolean): void {
        const db = getConnection();
        db.prepare(`
            UPDATE projects
            SET isArchived = ?
            WHERE project_id = ?
        `).run(isArchived ? 1 : 0, projectId);
    },

    deleteProjectPath(projectPath: string): void {
        const db = getConnection();
        const normalizedProjectPath = normalizeProjectPath(projectPath);
        db.prepare(`
            DELETE FROM projects
            WHERE project_path = ?
        `).run(normalizedProjectPath);
    },

    deleteProjectById(projectId: string): void {
        const db = getConnection();
        db.prepare(`
            DELETE FROM projects
            WHERE project_id = ?
        `).run(projectId);
    },
};
