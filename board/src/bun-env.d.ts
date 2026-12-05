declare namespace Bun {
  interface Socket<T = undefined> {
    data: T
    write(data: string | Uint8Array): number
    end(): void
  }

  interface SocketHandler<T = undefined> {
    open?(socket: Socket<T>): void
    data?(socket: Socket<T>, chunk: string | Uint8Array): void
    drain?(socket: Socket<T>): void
    error?(socket: Socket<T>, error: Error): void
    close?(socket: Socket<T>): void
  }

  interface UnixListener {
    stop(closeActiveConnections?: boolean): void
  }

  function listen<T = undefined>(options: { unix: string; socket: SocketHandler<T> }): UnixListener
  function connect<T = undefined>(options: { unix: string; socket: SocketHandler<T> }): Promise<Socket<T>>

  const stdin: {
    text(): Promise<string>
  }
}
