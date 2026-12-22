import { CLOUDINARY_CHUNK_BYTES, cloudinaryUpload } from './cloudinary-upload';

class FakeXhr {
  static all: FakeXhr[] = [];
  headers: Record<string, string> = {};
  upload: { onprogress?: (e: { loaded: number }) => void } = {};
  status = 0;
  responseText = '';
  form!: FormData;
  onload?: () => void;
  onerror?: () => void;
  abort = vi.fn();
  constructor() { FakeXhr.all.push(this); }
  open = vi.fn();
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(form: FormData) { this.form = form; }
  answer(status: number, body = '{}') { this.status = status; this.responseText = body; this.onload?.(); }
}

describe('cloudinaryUpload', () => {
  const setup = (size: number) => {
    const file = new File([new Uint8Array(size)], 'a.mp4', { type: 'video/mp4' });
    const options = {
      endpoint: 'https://api.test/upload', fields: { signature: 'sig', public_id: 'yoga_1' }, retryDelays: [0, 1000],
      onProgress: vi.fn(), onError: vi.fn(), onSuccess: vi.fn()
    };
    return { options, upload: cloudinaryUpload(file, options) };
  };

  beforeEach(() => {
    FakeXhr.all = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('sends a small file in one signed request', () => {
    const { upload, options } = setup(100);
    upload.start();
    const [xhr] = FakeXhr.all;
    expect(xhr.open).toHaveBeenCalledWith('POST', 'https://api.test/upload');
    expect(xhr.headers).toEqual({});
    expect(xhr.form.get('signature')).toBe('sig');
    expect(xhr.form.get('public_id')).toBe('yoga_1');
    xhr.answer(200);
    expect(options.onSuccess).toHaveBeenCalledTimes(1);
  });

  it('sends a large file chunk by chunk under one upload id', () => {
    const size = CLOUDINARY_CHUNK_BYTES + 50;
    const { upload, options } = setup(size);
    upload.start();
    FakeXhr.all[0].upload.onprogress!({ loaded: 500 });
    expect(options.onProgress).toHaveBeenLastCalledWith(500, size);
    FakeXhr.all[0].answer(200, '{"done":false}');
    expect(options.onSuccess).not.toHaveBeenCalled();
    const [first, second] = FakeXhr.all;
    expect(first.headers['Content-Range']).toBe(`bytes 0-${CLOUDINARY_CHUNK_BYTES - 1}/${size}`);
    expect(second.headers['Content-Range']).toBe(`bytes ${CLOUDINARY_CHUNK_BYTES}-${size - 1}/${size}`);
    expect(second.headers['X-Unique-Upload-Id']).toBe(first.headers['X-Unique-Upload-Id']);
    second.answer(200, '{"done":true}');
    expect(options.onSuccess).toHaveBeenCalledTimes(1);
  });

  it('retries network errors, then gives up', () => {
    const { upload, options } = setup(100);
    upload.start();
    FakeXhr.all[0].onerror!();
    vi.advanceTimersByTime(0);
    FakeXhr.all[1].answer(500);
    vi.advanceTimersByTime(1000);
    expect(options.onError).not.toHaveBeenCalled();
    FakeXhr.all[2].onerror!();
    expect(options.onError).toHaveBeenCalledTimes(1);
    expect(FakeXhr.all).toHaveLength(3);
  });

  it('reports a refusal at once with the message of Cloudinary', () => {
    const { upload, options } = setup(100);
    upload.start();
    FakeXhr.all[0].answer(400, '{"error":{"message":"File size too large"}}');
    vi.advanceTimersByTime(5000);
    expect(options.onError.mock.calls[0][0].message).toBe('File size too large');
    expect(FakeXhr.all).toHaveLength(1);
  });

  it('stops when cancelled', () => {
    const { upload, options } = setup(100);
    upload.start();
    void upload.abort();
    FakeXhr.all[0].answer(200);
    expect(FakeXhr.all[0].abort).toHaveBeenCalled();
    expect(options.onSuccess).not.toHaveBeenCalled();
  });
});
