import { useId } from "react";
import { readTransferDetails, TRANSFER_PURPOSES, transferDirectionLabel, writeTransferDetails } from "../lib/transferDetails";

type Props = {
  value?: string;
  onChange: (value: string | undefined) => void;
  disabled?: boolean;
  full?: boolean;
};

export default function TransferDetailsField({ value, onChange, disabled, full }: Props) {
  const id = useId();
  const details = readTransferDetails(value);
  const fields = <>
    <div className="form-field">
      <label htmlFor={`${id}-purpose`}>转账用途</label>
      <select id={`${id}-purpose`} value={details.purpose ?? ""} disabled={disabled} onChange={event => {
        const purpose = TRANSFER_PURPOSES.find(option => option === event.target.value);
        onChange(writeTransferDetails({ ...details, purpose }));
      }}>
        <option value="">未选择</option>
        {TRANSFER_PURPOSES.map(purpose => <option key={purpose} value={purpose}>{purpose}</option>)}
      </select>
    </div>
    <div className="form-field">
      <label htmlFor={`${id}-direction`}>资金方向</label>
      <select id={`${id}-direction`} value={details.direction ?? ""} disabled={disabled} onChange={event => {
        const direction = (["in", "out"] as const).find(option => option === event.target.value);
        onChange(writeTransferDetails({ ...details, direction }));
      }}>
        <option value="">未选择</option>
        <option value="in">{transferDirectionLabel("in", details.purpose)}</option>
        <option value="out">{transferDirectionLabel("out", details.purpose)}</option>
      </select>
    </div>
  </>;
  return full ? <div className="form-field full transaction-editor-categories">{fields}</div> : fields;
}
