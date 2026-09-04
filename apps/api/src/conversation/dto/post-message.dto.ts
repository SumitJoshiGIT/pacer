import { IsArray, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class PostMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  content: string;

  // Which BYOM instance answers this message, per-message (the chat
  // picker re-sends whatever's currently selected on every send, not just
  // once per conversation) — omit to use the project's default instance.
  @IsOptional()
  @IsUUID()
  instanceId?: string;

  // Citation ids the user explicitly picked (chat UI's "pin as reference"
  // chip control) — always force-included in this turn's retrieved
  // context, ahead of fresh similarity search. Not @IsUUID: these are
  // embedding_ids or node_hashes (opaque sha256-hex strings), not UUIDs.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  pinnedCitationIds?: string[];
}
