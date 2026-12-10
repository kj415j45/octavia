import { Global } from './global';

interface AuthorSummary {
	uid: string;
	name: string | null;
	ingameName: string | null;
}

export interface AssociatedAuthor extends AuthorSummary {
	avatar: string | null;
}

interface AuthorRow {
	uid: string;
	name: string | null;
	ingame_name: string | null;
}

export class AuthorAssociationError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

function authorUid(value: unknown): string {
	if (typeof value !== 'string' || !/^[mh]\d+$/.test(value)) {
		throw new AuthorAssociationError('需要带 m 或 h 前缀的完整作者 UID', 400);
	}
	return value;
}

function snapshot(value: unknown, uid: string): string {
	if (!Array.isArray(value) || value.length === 0 || !value.every((item) => typeof item === 'string' && /^[mh]\d+$/.test(item))) {
		throw new AuthorAssociationError('无效的关联快照，请重新查询', 400);
	}
	const members: string[] = value;
	if (new Set(members).size !== members.length || !members.includes(uid)) {
		throw new AuthorAssociationError('无效的关联快照，请重新查询', 400);
	}
	return JSON.stringify([...members].sort());
}

export async function getAssociatedAuthors(uid: string): Promise<AssociatedAuthor[]> {
	const rows = await Global.getEnv().DB.prepare(
		`SELECT author.uid, author.name, author.ingame_name, author.avatar
		 FROM author_association AS member
		 JOIN author ON author.uid = member.uid
		 WHERE member.group_id = (SELECT group_id FROM author_association WHERE uid = ?)
		   AND member.uid != ?
		 ORDER BY member.uid`,
	).bind(uid, uid).all<AuthorRow & { avatar: string | null }>();
	return rows.results.map((row) => ({ uid: row.uid, name: row.name, ingameName: row.ingame_name, avatar: row.avatar }));
}

async function getMembers(uid: string): Promise<AuthorSummary[]> {
	const rows = await Global.getEnv().DB.prepare(
		`SELECT uid, name, ingame_name FROM author
		 WHERE uid = ? OR uid IN (
		   SELECT uid FROM author_association
		   WHERE group_id = (SELECT group_id FROM author_association WHERE uid = ?)
		 )
		 ORDER BY uid`,
	).bind(uid, uid).all<AuthorRow>();
	if (!rows.results.some((row) => row.uid === uid)) {
		throw new AuthorAssociationError(`未找到作者: ${uid}`, 404);
	}
	return rows.results.map((row) => ({ uid: row.uid, name: row.name, ingameName: row.ingame_name }));
}

// Freeze both membership sets before modifying rows, including when merging two existing groups.
const memberCte = `
	source(uid) AS MATERIALIZED (
		SELECT uid FROM author_association
		WHERE group_id = (SELECT group_id FROM author_association WHERE uid = ?1)
		UNION SELECT ?1
	),
	target(uid) AS MATERIALIZED (
		SELECT uid FROM author_association
		WHERE group_id = (SELECT group_id FROM author_association WHERE uid = ?2)
		UNION SELECT ?2
	)`;

export async function manageAuthorAssociation(body: Record<string, unknown>): Promise<Record<string, unknown>> {
	const uid = authorUid(body.uid);
	if (body.operation === 'inspect') {
		return { members: await getMembers(uid) };
	}

	const targetUid = authorUid(body.target_uid);
	if (uid === targetUid) {
		throw new AuthorAssociationError('不能关联或移除自身', 400);
	}

	if (body.operation === 'preview') {
		const [source, target] = await Promise.all([getMembers(uid), getMembers(targetUid)]);
		if (source.some((member) => member.uid === targetUid)) {
			throw new AuthorAssociationError('这两个作者已经关联', 409);
		}
		return { source, target };
	}

	if (body.operation === 'merge') {
		const sourceSnapshot = snapshot(body.source_snapshot, uid);
		const targetSnapshot = snapshot(body.target_snapshot, targetUid);
		const rows = await Global.getEnv().DB.prepare(
			`WITH ${memberCte},
			 members(uid) AS MATERIALIZED (SELECT uid FROM source UNION SELECT uid FROM target),
			 chosen(group_id) AS MATERIALIZED (
			   SELECT COALESCE(
			     (SELECT group_id FROM author_association WHERE uid = ?1),
			     (SELECT group_id FROM author_association WHERE uid = ?2), ?5
			   )
			 )
			 INSERT INTO author_association (uid, group_id)
			 SELECT members.uid, chosen.group_id FROM members, chosen
			 WHERE (SELECT json_group_array(uid) FROM (SELECT uid FROM source ORDER BY uid)) = ?3
			   AND (SELECT json_group_array(uid) FROM (SELECT uid FROM target ORDER BY uid)) = ?4
			   AND NOT EXISTS (SELECT 1 FROM source WHERE uid = ?2)
			   AND (SELECT COUNT(*) FROM members) = (SELECT COUNT(*) FROM author WHERE uid IN (SELECT uid FROM members))
			 ON CONFLICT(uid) DO UPDATE SET group_id = excluded.group_id
			 RETURNING uid`,
		).bind(uid, targetUid, sourceSnapshot, targetSnapshot, crypto.randomUUID()).all<{ uid: string }>();
		if (rows.results.length === 0) {
			throw new AuthorAssociationError('关联已发生变化，请重新预览', 409);
		}
		return { members: await getMembers(uid) };
	}

	if (body.operation === 'remove') {
		const membersSnapshot = snapshot(body.snapshot, uid);
		const rows = await Global.getEnv().DB.prepare(
			`WITH ${memberCte}
			 DELETE FROM author_association
			 WHERE uid IN (SELECT uid FROM source)
			   AND (uid = ?2 OR (SELECT COUNT(*) FROM source) = 2)
			   AND (SELECT json_group_array(uid) FROM (SELECT uid FROM source ORDER BY uid)) = ?3
			   AND (SELECT COUNT(*) FROM source) >= 2
			   AND EXISTS (SELECT 1 FROM source WHERE uid = ?2)
			   AND (SELECT COUNT(*) FROM source) = (SELECT COUNT(*) FROM author WHERE uid IN (SELECT uid FROM source))
			 RETURNING uid`,
		).bind(uid, targetUid, membersSnapshot).all<{ uid: string }>();
		if (rows.results.length === 0) {
			throw new AuthorAssociationError('关联已发生变化，请重新查询', 409);
		}
		return { members: await getMembers(uid) };
	}

	throw new AuthorAssociationError('未知的关联操作', 400);
}
