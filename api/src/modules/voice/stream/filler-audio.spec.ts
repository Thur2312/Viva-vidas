import { FillerAudioCache } from './filler-audio'

const synth = (chunks: Buffer[], fail = false): any => ({ async *stream() { if (fail) throw new Error('x'); for (const c of chunks) yield c } })

describe('FillerAudioCache', () => {
  it('sintetiza uma vez e reaproveita', async () => {
    const make = jest.fn(() => synth([Buffer.from([1, 2]), Buffer.from([3])]))
    const c = new FillerAudioCache(make)
    expect(c.get()).toBeUndefined()
    await c.warm(); await c.warm()
    expect(c.get()).toEqual(Buffer.from([1, 2, 3])); expect(make).toHaveBeenCalledTimes(1)
  })
  it('falha de TTS não lança nem fica guardada: tenta de novo depois', async () => {
    let fail = true
    const c = new FillerAudioCache(() => synth([Buffer.from([9])], fail))
    await expect(c.warm()).resolves.toBeUndefined(); expect(c.get()).toBeUndefined()
    fail = false; await c.warm(); expect(c.get()).toEqual(Buffer.from([9]))
  })
  it('descarta áudio grande demais e áudio vazio', async () => {
    const big = new FillerAudioCache(() => synth([Buffer.alloc(30_000)])); await big.warm(); expect(big.get()).toBeUndefined()
    const empty = new FillerAudioCache(() => synth([])); await empty.warm(); expect(empty.get()).toBeUndefined()
  })
  it('reset força nova síntese', async () => {
    const make = jest.fn(() => synth([Buffer.from([1])])); const c = new FillerAudioCache(make)
    await c.warm(); c.reset(); await c.warm(); expect(make).toHaveBeenCalledTimes(2)
  })
})
