import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { UserService } from './user.service';
import { PG_POOL } from '../database/database.module';

describe('UserService', () => {
  let service: UserService;
  const query = jest.fn();

  beforeEach(async () => {
    query.mockReset();
    const module: TestingModule = await Test.createTestingModule({
      providers: [UserService, { provide: PG_POOL, useValue: { query } }],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  const userRow = {
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.com',
    handle: 'ada',
    created_at: 't1',
    updated_at: 't2',
  };

  describe('findMe / findOne', () => {
    it('findMe delegates to findOne and maps the row', async () => {
      query.mockResolvedValueOnce({ rows: [userRow] });
      await expect(service.findMe('u1')).resolves.toEqual({
        id: 'u1',
        name: 'Ada',
        email: 'ada@example.com',
        handle: 'ada',
        createdAt: 't1',
        updatedAt: 't2',
      });
    });

    it('throws NotFoundException when the user does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.findOne('missing')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateMe / update', () => {
    it('updateMe delegates to update', async () => {
      query.mockResolvedValueOnce({
        rows: [{ ...userRow, name: 'Ada Lovelace' }],
      });
      await service.updateMe('u1', { name: 'Ada Lovelace' });

      expect(query.mock.calls[0][0]).toContain('SET name = $1');
      expect(query.mock.calls[0][1]).toEqual(['Ada Lovelace', 'u1']);
    });

    it('short-circuits to findOne when no fields are provided', async () => {
      query.mockResolvedValueOnce({ rows: [userRow] });
      await service.update('u1', {});
      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0][0]).toContain('SELECT * FROM users WHERE id');
    });

    it('rethrows a conflict unchanged when the update did not touch handle (no message to attach)', async () => {
      const original = Object.assign(new Error('dup'), { code: '23505' });
      query.mockRejectedValueOnce(original);
      await expect(service.update('u1', { name: 'New Name' })).rejects.toBe(
        original,
      );
    });

    it('maps a duplicate handle to ConflictException naming the handle', async () => {
      query.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: '23505' }),
      );
      await expect(
        service.update('u1', { handle: 'taken' }),
      ).rejects.toMatchObject({
        message: 'Handle "taken" is already in use',
      });
    });

    it('throws NotFoundException when the update matches no row', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.update('missing', { name: 'X' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('findAll', () => {
    it('delegates to paginate over the users table', async () => {
      query
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ count: '1' }] });
      const result = await service.findAll({}, 'u1');
      expect(result.items).toEqual([
        {
          id: 'u1',
          name: 'Ada',
          email: 'ada@example.com',
          handle: 'ada',
          createdAt: 't1',
          updatedAt: 't2',
        },
      ]);
      expect(result.total).toBe(1);
    });

    it('adds an ILIKE filter across name/email/handle when search is provided, shared by both count and data queries', async () => {
      query
        .mockResolvedValueOnce({ rows: [userRow] })
        .mockResolvedValueOnce({ rows: [{ count: '1' }] });

      await service.findAll({ search: 'ada' }, 'u1');

      const [dataSql, dataValues] = query.mock.calls[0];
      expect(dataSql).toContain('name ILIKE $2 OR email ILIKE $2 OR handle ILIKE $2');
      expect(dataSql).toContain('lower(email) = lower($3)');
      expect(dataValues.slice(0, 3)).toEqual(['u1', '%ada%', 'ada']);

      expect(query.mock.calls[1][1]).toEqual(['u1', '%ada%', 'ada']);
    });
  });
});
