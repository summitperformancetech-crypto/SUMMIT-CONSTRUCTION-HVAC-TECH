export type ReviewStatus='EXTRACTED'|'UNRESOLVED'|'ACCEPTED'|'OVERRIDDEN';
export type BBoxPx=[number,number,number,number];
export interface Provenance{source_sheet_id:string}
export interface Measured<T>{value:T|null;unit:string;provenance:Provenance;status:ReviewStatus;unresolved_reason?:string}
