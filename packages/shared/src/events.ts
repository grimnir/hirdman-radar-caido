import type {
  DomainsDelta,
  JobsDto,
  MetaDto,
  PendingDto,
  ProjectDto,
  RowsDelta,
} from "./dto";

/** The events the backend sends the page, by name, with what each carries. */
export type RadarEvents = {
  /** At most one per project every 250 ms. */
  "radar:rows": RowsDelta;
  /** At most one per project every 250 ms. */
  "radar:domains": DomainsDelta;
  "radar:jobs": JobsDto;
  "radar:meta": MetaDto;
  "radar:project": ProjectDto;
  "radar:pending": PendingDto;
};
