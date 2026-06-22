import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Actor, PocketIc, PocketIcServer } from '@dfinity/pic';
import { Principal } from '@icp-sdk/core/principal';
import { IDL } from '@icp-sdk/core/candid';
import { resolve } from 'path';

import { idlFactory, init as initFactory } from '../.dfx/local/canisters/icrc7/service.did.js';

interface Account {
  owner: Principal;
  subaccount: [] | [Uint8Array];
}

const WASM_PATH = resolve(__dirname, '../.dfx/local/canisters/icrc7/icrc7.wasm.gz');

const OWNER = Principal.fromText('rrkah-fqaaa-aaaaa-aaaaq-cai');
const ALICE = Principal.fromText('renrk-eyaaa-aaaaa-aaada-cai');
const BOB = Principal.fromText('rno2w-sqaaa-aaaaa-aaacq-cai');
const CAROL = Principal.fromText('rdmx6-jaaaa-aaaaa-aaadq-cai');

function account(owner: Principal): Account {
  return {
    owner,
    subaccount: [],
  };
}

async function mintAlpha(actor: Actor<any>, owner: Principal, tokenId = 1n) {
  const mintResult = await actor.icrcX_mint([
    {
      token_id: tokenId,
      owner: [account(owner)],
      metadata: { Text: 'Alpha' },
      memo: [],
      override: false,
      created_at_time: [],
    },
  ]);

  expect(mintResult).toHaveLength(1);
  expect(mintResult[0].Ok).toBeDefined();
}

function expectBatchErr(result: any, errKey: string) {
  expect(result).toHaveLength(1);
  expect(result[0]).toHaveLength(1);
  expect(result[0][0].Err).toBeDefined();
  expect(result[0][0].Err[errKey]).toBeDefined();
}

function oversizedMemo() {
  return [Uint8Array.from({ length: 257 }, () => 7)];
}

function initArgs() {
  return {
    icrc3_args: [{
      maxRecordsToArchive: 10_000n,
      archiveIndexType: { Stable: null },
      maxArchivePages: 62_500n,
      settleToRecords: 2_000n,
      archiveCycles: 2_000_000_000_000n,
      maxActiveRecords: 4_000n,
      maxRecordsInArchiveInstance: 5_000_000n,
      archiveControllers: [],
      supportedBlocks: [],
    }],
    icrc37_args: [
      {
        deployer: OWNER,
        max_approvals: [100n],
        max_approvals_per_token_or_collection: [25n],
        settle_to_approvals: [20n],
        max_revoke_approvals: [25n],
        collection_approval_requires_token: [false],
      },
    ],
    icrc7_args: [
      {
        deployer: OWNER,
        allow_transfers: [true],
        supply_cap: [],
        tx_window: [86_400_000_000_000n],
        burn_account: [],
        default_take_value: [50n],
        logo: ['https://example.com/logo.svg'],
        permitted_drift: [60_000_000_000n],
        name: ['Example NFT'],
        description: ['Example NFT collection wired to local icrc7/icrc37'],
        max_take_value: [100n],
        max_update_batch_size: [20n],
        max_query_batch_size: [20n],
        max_memo_size: [256n],
        supported_standards: [],
        symbol: ['ENFT'],
      },
    ],
  };
}

describe('icrc_nft example', () => {
  let server: PocketIcServer;
  let pic: PocketIc;
  let actor: Actor<any>;

  beforeAll(async () => {
    server = await PocketIcServer.start();
  });

  afterAll(async () => {
    await server.stop();
  });

  beforeEach(async () => {
    pic = await PocketIc.create(server.getUrl());

    const fixture = await pic.setupCanister({
      idlFactory,
      wasm: WASM_PATH,
      arg: IDL.encode(initFactory({ IDL }), [initArgs()]),
      sender: OWNER,
    });

    actor = fixture.actor;
  });

  afterEach(async () => {
    await pic.tearDown();
  });

  it('serves configured ICRC-7 metadata and standards', async () => {
    expect(await actor.icrc7_name()).toBe('Example NFT');
    expect(await actor.icrc7_symbol()).toBe('ENFT');
    expect(await actor.icrc7_description()).toEqual(['Example NFT collection wired to local icrc7/icrc37']);

    const standards = await actor.icrc10_supported_standards();
    expect(standards.map((item: { name: string }) => item.name)).toEqual([
      'ICRC-7',
      'ICRC-10',
      'ICRC-37',
    ]);
  });

  it('mints tokens and reports ownership through ICRC-7 queries', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);
    expect(await actor.icrc7_total_supply()).toBe(1n);

    const owners = await actor.icrc7_owner_of([1n]);
    expect(owners[0][0].owner.toText()).toBe(ALICE.toText());

    const tokensOfAlice = await actor.icrc7_tokens_of(account(ALICE), [], []);
    expect(tokensOfAlice).toEqual([1n]);
  });

  it('approves and transfers a token via ICRC-37 and records block types in ICRC-3', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);

    expect(approveResults[0][0].Ok).toBeDefined();

    const approved = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approved).toEqual([true]);

    actor.setPrincipal(BOB);
    const transferResults = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);

    expect(transferResults[0][0].Ok).toBeDefined();

    const owners = await actor.icrc7_owner_of([1n]);
    expect(owners[0][0].owner.toText()).toBe(CAROL.toText());

    const blockTypes = await actor.icrc3_supported_block_types();
    expect(blockTypes.map((item: { block_type: string }) => item.block_type)).toEqual(
      expect.arrayContaining(['7mint', '37approve', '37xfer'])
    );

    const ledger = await actor.icrc3_get_blocks([{ start: 0n, length: 10n }]);
    expect(ledger.log_length).toBeGreaterThanOrEqual(3n);
  });

  it('supports collection approvals and collection revoke flow', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveCollectionResults = await actor.icrc37_approve_collection([
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);

    expect(approveCollectionResults[0][0].Ok).toBeDefined();

    const approvals = await actor.icrc37_get_collection_approvals(account(ALICE), [], []);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].spender.owner.toText()).toBe(BOB.toText());

    const approvedBeforeRevoke = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approvedBeforeRevoke).toEqual([true]);

    const revokeResults = await actor.icrc37_revoke_collection_approvals([
      {
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [account(BOB)],
      },
    ]);

    expect(revokeResults[0][0].Ok).toBeDefined();

    const approvalsAfterRevoke = await actor.icrc37_get_collection_approvals(account(ALICE), [], []);
    expect(approvalsAfterRevoke).toHaveLength(0);

    const approvedAfterRevoke = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approvedAfterRevoke).toEqual([false]);

    const blockTypes = await actor.icrc3_supported_block_types();
    expect(blockTypes.map((item: { block_type: string }) => item.block_type)).toEqual(
      expect.arrayContaining(['37approve_coll', '37revoke_coll'])
    );
  });

  it('maps self-spender collection approvals to a generic unauthorized error', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveCollectionResults = await actor.icrc37_approve_collection([
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(ALICE),
        },
      },
    ]);

    expect(approveCollectionResults).toHaveLength(1);
    expect(approveCollectionResults[0]).toHaveLength(1);
    expect(approveCollectionResults[0][0].Err).toBeDefined();
    expect(approveCollectionResults[0][0].Err.GenericError).toEqual({
      error_code: 10n,
      message: 'unauthorized',
    });

    const approvals = await actor.icrc37_get_collection_approvals(account(ALICE), [], []);
    expect(approvals).toHaveLength(0);
  });

  it('does not let another principal revoke someone else\'s collection approval', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveCollectionResults = await actor.icrc37_approve_collection([
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);

    expect(approveCollectionResults[0][0].Ok).toBeDefined();

    actor.setPrincipal(CAROL);
    const revokeResults = await actor.icrc37_revoke_collection_approvals([
      {
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [account(BOB)],
      },
    ]);

    expect(revokeResults[0][0].Ok).toBeDefined();

    actor.setPrincipal(ALICE);
    const approvals = await actor.icrc37_get_collection_approvals(account(ALICE), [], []);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].spender.owner.toText()).toBe(BOB.toText());

    const approved = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approved).toEqual([true]);
  });

  it('supports token approval revoke flow', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(approveResults[0][0].Ok).toBeDefined();

    const revokeResults = await actor.icrc37_revoke_token_approvals([
      {
        token_id: 1n,
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [account(BOB)],
      },
    ]);

    expect(revokeResults[0][0].Ok).toBeDefined();

    const tokenApprovals = await actor.icrc37_get_token_approvals([1n], [], []);
    expect(tokenApprovals).toHaveLength(0);

    const approved = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approved).toEqual([false]);

    const blockTypes = await actor.icrc3_supported_block_types();
    expect(blockTypes.map((item: { block_type: string }) => item.block_type)).toEqual(
      expect.arrayContaining(['37approve', '37revoke'])
    );
  });

  it('returns mixed per-item results for batched transfer_from calls', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE, 1n);
    await mintAlpha(actor, ALICE, 2n);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(approveResults[0][0].Ok).toBeDefined();

    actor.setPrincipal(BOB);
    const transferResults = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 999n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);

    expect(transferResults).toHaveLength(2);
    expect(transferResults[0][0].Ok).toBeDefined();
    expect(transferResults[1][0].Err.NonExistingTokenId).toBeDefined();

    const owners = await actor.icrc7_owner_of([1n, 2n, 999n]);
    expect(owners[0][0].owner.toText()).toBe(CAROL.toText());
    expect(owners[1][0].owner.toText()).toBe(ALICE.toText());
    expect(owners[2]).toEqual([]);
  });

  it('rejects approvals for nonexistent token ids', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 999n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);

    expectBatchErr(approveResults, 'NonExistingTokenId');
    expect(await actor.icrc37_get_token_approvals([999n], [], [])).toEqual([]);
  });

  it('clears token-specific approvals after transfer', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(approveResults[0][0].Ok).toBeDefined();
    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toHaveLength(1);

    actor.setPrincipal(BOB);
    const transferResults = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);
    expect(transferResults[0][0].Ok).toBeDefined();

    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toEqual([]);

    const approved = await actor.icrc37_is_approved([
      {
        token_id: 1n,
        from_subaccount: [],
        spender: account(BOB),
      },
    ]);
    expect(approved).toEqual([false]);

    const secondTransferResults = await actor.icrc37_transfer_from([
      {
        to: account(ALICE),
        spender_subaccount: [],
        token_id: 1n,
        from: account(CAROL),
        memo: [],
        created_at_time: [],
      },
    ]);
    expectBatchErr(secondTransferResults, 'Unauthorized');
  });

  it('burns a token and records the burn in ICRC-3', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const burnResult = await actor.icrcX_burn({
      memo: [],
      tokens: [1n],
      created_at_time: [],
    });

    expect(burnResult.Ok).toBeDefined();
    expect(await actor.icrc7_total_supply()).toBe(0n);
    expect(await actor.icrc7_tokens_of(account(ALICE), [], [])).toEqual([]);

    const owners = await actor.icrc7_owner_of([1n]);
    expect(owners).toEqual([[]]);

    const blockTypes = await actor.icrc3_supported_block_types();
    expect(blockTypes.map((item: { block_type: string }) => item.block_type)).toEqual(
      expect.arrayContaining(['7burn'])
    );

    const ledger = await actor.icrc3_get_blocks([{ start: 0n, length: 10n }]);
    expect(ledger.log_length).toBeGreaterThanOrEqual(2n);
  });

  it('clears token-specific approvals after burn', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(approveResults[0][0].Ok).toBeDefined();
    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toHaveLength(1);

    const burnResult = await actor.icrcX_burn({
      memo: [],
      tokens: [1n],
      created_at_time: [],
    });
    expect(burnResult.Ok).toBeDefined();

    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toEqual([]);

    actor.setPrincipal(BOB);
    const transferResults = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);
    expectBatchErr(transferResults, 'NonExistingTokenId');
  });

  it('rejects unauthorized transfer_from calls without approval', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(BOB);
    const transferResults = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);

    expectBatchErr(transferResults, 'Unauthorized');

    const owners = await actor.icrc7_owner_of([1n]);
    expect(owners[0][0].owner.toText()).toBe(ALICE.toText());
  });

  it('rejects token approvals created in the future', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approvalResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [18_446_744_073_709_551_615n],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);

    expectBatchErr(approvalResults, 'CreatedInFuture');
  });

  it('rejects too-old created_at_time values across approve, revoke, transfer, and burn', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const approveTooOld = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [1n],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expectBatchErr(approveTooOld, 'TooOld');

    const approveOk = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(approveOk[0][0].Ok).toBeDefined();

    const revokeTooOld = await actor.icrc37_revoke_token_approvals([
      {
        token_id: 1n,
        memo: [],
        from_subaccount: [],
        created_at_time: [1n],
        spender: [account(BOB)],
      },
    ]);
    expectBatchErr(revokeTooOld, 'TooOld');

    actor.setPrincipal(BOB);
    const transferTooOld = await actor.icrc37_transfer_from([
      {
        to: account(CAROL),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [1n],
      },
    ]);
    expectBatchErr(transferTooOld, 'TooOld');

    actor.setPrincipal(ALICE);
    const burnTooOld = await actor.icrcX_burn({
      memo: [],
      tokens: [1n],
      created_at_time: [1n],
    });
    expect(burnTooOld.Err.TooOld).toBeDefined();
  });

  it('supports revoke-all semantics for token and collection approvals', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE, 1n);
    await mintAlpha(actor, ALICE, 2n);

    actor.setPrincipal(ALICE);
    const tokenApproveResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(CAROL),
        },
      },
    ]);
    expect(tokenApproveResults[0][0].Ok).toBeDefined();
    expect(tokenApproveResults[1][0].Ok).toBeDefined();

    const collectionApproveResults = await actor.icrc37_approve_collection([
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(CAROL),
        },
      },
    ]);
    expect(collectionApproveResults[0][0].Ok).toBeDefined();
    expect(collectionApproveResults[1][0].Ok).toBeDefined();

    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toHaveLength(2);
    expect(await actor.icrc37_get_collection_approvals(account(ALICE), [], [])).toHaveLength(2);

    const revokeTokenAll = await actor.icrc37_revoke_token_approvals([
      {
        token_id: 1n,
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [],
      },
    ]);
    expect(revokeTokenAll[0][0].Ok).toBeDefined();
    expect(await actor.icrc37_get_token_approvals([1n], [], [])).toEqual([]);

    const revokeCollectionAll = await actor.icrc37_revoke_collection_approvals([
      {
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [],
      },
    ]);
    expect(revokeCollectionAll[0][0].Ok).toBeDefined();
    expect(await actor.icrc37_get_collection_approvals(account(ALICE), [], [])).toEqual([]);
  });

  it('paginates token and approval listings', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE, 1n);
    await mintAlpha(actor, ALICE, 2n);
    await mintAlpha(actor, ALICE, 3n);

    actor.setPrincipal(ALICE);
    const approveTokenResults = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
      {
        token_id: 1n,
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(CAROL),
        },
      },
    ]);
    expect(approveTokenResults[0][0].Ok).toBeDefined();
    expect(approveTokenResults[1][0].Ok).toBeDefined();

    const approveCollectionResults = await actor.icrc37_approve_collection([
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
      {
        approval_info: {
          memo: [],
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(CAROL),
        },
      },
    ]);
    expect(approveCollectionResults[0][0].Ok).toBeDefined();
    expect(approveCollectionResults[1][0].Ok).toBeDefined();

    expect(await actor.icrc7_tokens([], [2n])).toEqual([1n, 2n]);
    expect(await actor.icrc7_tokens([2n], [2n])).toEqual([3n]);
    expect(await actor.icrc7_tokens_of(account(ALICE), [], [2n])).toEqual([1n, 2n]);
    expect(await actor.icrc7_tokens_of(account(ALICE), [2n], [2n])).toEqual([3n]);

    const allTokenApprovals = await actor.icrc37_get_token_approvals([1n], [], []);
    const tokenPage1 = await actor.icrc37_get_token_approvals([1n], [], [1n]);
    expect(allTokenApprovals).toHaveLength(2);
    expect(tokenPage1).toHaveLength(1);
    expect(
      allTokenApprovals.map((item: any) => item.approval_info.spender.owner.toText()).sort()
    ).toEqual([BOB.toText(), CAROL.toText()].sort());
    expect(
      [BOB.toText(), CAROL.toText()]
    ).toContain(tokenPage1[0].approval_info.spender.owner.toText());

    const collectionPage1 = await actor.icrc37_get_collection_approvals(account(ALICE), [], [1n]);
    const collectionPage2 = await actor.icrc37_get_collection_approvals(account(ALICE), [collectionPage1[0]], [1n]);
    expect(collectionPage1).toHaveLength(1);
    expect(collectionPage2).toHaveLength(1);
    expect(
      [collectionPage1[0].spender.owner.toText(), collectionPage2[0].spender.owner.toText()].sort()
    ).toEqual([BOB.toText(), CAROL.toText()].sort());
  });

  it('rejects same-account transfers and oversize memos', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(BOB);
    const sameAccountTransfer = await actor.icrc37_transfer_from([
      {
        to: account(ALICE),
        spender_subaccount: [],
        token_id: 1n,
        from: account(ALICE),
        memo: [],
        created_at_time: [],
      },
    ]);
    expect(sameAccountTransfer[0][0].Err.GenericError).toEqual({
      error_code: 444n,
      message: 'cannot transfer tokens to same account',
    });

    actor.setPrincipal(ALICE);
    const oversizedApprove = await actor.icrc37_approve_tokens([
      {
        token_id: 1n,
        approval_info: {
          memo: oversizedMemo(),
          from_subaccount: [],
          created_at_time: [],
          expires_at: [],
          spender: account(BOB),
        },
      },
    ]);
    expect(oversizedApprove[0][0].Err.GenericBatchError).toEqual({
      error_code: 111n,
      message: 'invalid memo. must be less than 256 bits',
    });

    await expect(
      actor.icrc37_revoke_token_approvals([
        {
          token_id: 1n,
          memo: oversizedMemo(),
          from_subaccount: [],
          created_at_time: [],
          spender: [account(BOB)],
        },
      ])
    ).rejects.toThrow(/RevokeTokenApprovals arguments exceed dimensional limits/);

    actor.setPrincipal(BOB);
    await expect(
      actor.icrc37_transfer_from([
        {
          to: account(CAROL),
          spender_subaccount: [],
          token_id: 1n,
          from: account(ALICE),
          memo: oversizedMemo(),
          created_at_time: [],
        },
      ])
    ).rejects.toThrow(/TransferFrom arguments exceed dimensional limits/);
  });

  it('treats token approval revoke with no approval as a no-op success', async () => {
    actor.setPrincipal(OWNER);
    await mintAlpha(actor, ALICE);

    actor.setPrincipal(ALICE);
    const revokeResults = await actor.icrc37_revoke_token_approvals([
      {
        token_id: 1n,
        memo: [],
        from_subaccount: [],
        created_at_time: [],
        spender: [account(BOB)],
      },
    ]);

    expect(revokeResults[0][0].Ok).toBeDefined();

    const tokenApprovals = await actor.icrc37_get_token_approvals([1n], [], []);
    expect(tokenApprovals).toHaveLength(0);
  });
});
