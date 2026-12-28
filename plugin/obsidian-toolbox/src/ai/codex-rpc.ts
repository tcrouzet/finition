import {errorOf, record} from '../common';

type Message = Record<string, unknown>;
export function launchCodex(start: typeof import('child_process').spawn, executable: string, args: string[], options: import('child_process').SpawnOptionsWithoutStdio) {
    return start(executable, ['app-server','--listen','stdio://',...args], {...options,stdio:'pipe'});
}

export function codexRequests(write: (message: Message)=>void, describe: (error: Message, method: string, params: Message)=>Error, onTimeout?: (method: string)=>void) {
    let nextId=0;
    const pending=new Map<number,{method:string;params:Message;resolve:(result:Message)=>void;reject:(error:Error)=>void;timer?:number}>();
    function request(method: string, params: Message): Promise<Message> {
        return new Promise((resolve,reject)=>{
            const id=++nextId;
            const timer=onTimeout ? window.setTimeout(()=>onTimeout(method),30000) : undefined;
            pending.set(id,{method,params,resolve,reject,timer});
            try {write({id,method,params});}
            catch(error){pending.delete(id);if(timer!==undefined) window.clearTimeout(timer);reject(errorOf(error));}
        });
    }
    function receive(message: Message) {
        if(typeof message.id!=='number' || message.method!==undefined) return;
        const entry=pending.get(message.id);
        if(!entry) return;
        pending.delete(message.id);
        if(entry.timer!==undefined) window.clearTimeout(entry.timer);
        if(message.error) entry.reject(describe(record(message.error),entry.method,entry.params));
        else entry.resolve(record(message.result));
    }
    function fail(error: Error) {
        for(const entry of pending.values()){if(entry.timer!==undefined) window.clearTimeout(entry.timer);entry.reject(error);}
        pending.clear();
    }
    return {request,receive,fail};
}
