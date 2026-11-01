import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { buildSetClause } from '../database/build-set-clause';
import { PG_POOL } from '../database/database.module';
import { paginate } from '../database/paginate';
import { throwOnPgWriteError } from '../database/pg-errors';
import { FindUsersQueryDto } from './dto/find-users-query.dto';
import { PaginatedResult } from '../common/interfaces/paginated-result.interface';
import { UpdateUserDto } from './dto/update-user.dto';
import { User } from './interfaces/user.interface';

interface UserRow {
  id: string;
  name: string;
  email: string;
  handle: string;
  created_at: string;
  updated_at: string;
}

function mapUserRow(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    handle: row.handle,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SHARES_ORG_WITH_ACTOR = `(id = $1 OR id IN (
  SELECT theirs.user_id FROM org_members mine
    JOIN org_members theirs ON theirs.org_id = mine.org_id
   WHERE mine.user_id = $1))`;

@Injectable()
export class UserService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  findMe(userId: string): Promise<User> {
    return this.findOne(userId);
  }

  updateMe(userId: string, dto: UpdateUserDto): Promise<User> {
    return this.update(userId, dto);
  }

  /**
   * For people pickers. Search reaches people the caller shares an org with.
   * Anyone else is found only by their exact email or handle, which is what
   * inviting an outsider needs, without making the user base enumerable.
   */
  findAll(query: FindUsersQueryDto, actorId: string): Promise<PaginatedResult<User>> {
    const values: unknown[] = [actorId];
    let whereSql = ` WHERE ${SHARES_ORG_WITH_ACTOR}`;
    if (query.search) {
      values.push(`%${query.search}%`, query.search);
      const like = `$${values.length - 1}`;
      const exact = `$${values.length}`;
      whereSql = ` WHERE (${SHARES_ORG_WITH_ACTOR} AND (name ILIKE ${like} OR email ILIKE ${like} OR handle ILIKE ${like}))
                      OR lower(email) = lower(${exact}) OR handle = ${exact}`;
    }

    return paginate<UserRow, User>(this.pool, {
      selectSql: `SELECT * FROM users${whereSql}`,
      countSql: `SELECT COUNT(*) FROM users${whereSql}`,
      values,
      page: query.page,
      limit: query.limit,
      mapRow: mapUserRow,
    });
  }

  /** Same visibility as search: a stranger's id reads as not found. */
  async findVisible(userId: string, actorId: string): Promise<User> {
    const result = await this.pool.query<UserRow>(`SELECT * FROM users WHERE id = $2 AND ${SHARES_ORG_WITH_ACTOR}`, [actorId, userId]);
    if (result.rows.length === 0) {
      throw new NotFoundException('User not found');
    }
    return mapUserRow(result.rows[0]);
  }

  async findOne(userId: string): Promise<User> {
    const result = await this.pool.query<UserRow>(`SELECT * FROM users WHERE id = $1`, [userId]);
    if (result.rows.length === 0) {
      throw new NotFoundException('User not found');
    }
    return mapUserRow(result.rows[0]);
  }

  async update(userId: string, dto: UpdateUserDto): Promise<User> {
    const { setSql, values } = buildSetClause({ name: dto.name, handle: dto.handle });
    if (!setSql) {
      return this.findOne(userId);
    }

    let result: { rows: UserRow[] };
    try {
      result = await this.pool.query<UserRow>(
        `UPDATE users SET ${setSql}, updated_at = now() WHERE id = $${values.length + 1} RETURNING *`,
        [...values, userId],
      );
    } catch (err) {
      throwOnPgWriteError(err, { conflict: dto.handle ? `Handle "${dto.handle}" is already in use` : undefined });
    }

    if (result.rows.length === 0) {
      throw new NotFoundException('User not found');
    }
    return mapUserRow(result.rows[0]);
  }
}
