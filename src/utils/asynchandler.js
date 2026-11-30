// using .then().catch()

const asyncHandler = (requestHandler) => {
    return (req, res, next) => {
        Promise.resolve(requestHandler(req, res, next))
        .catch((err) => {
            res.status(err.status || 500).json({
                message: err.message || "Internal Server Error",
                success: false,
            });
            next(err);
        })
    }
}

export { asyncHandler };



// using try catch : 

// const asyncHandler = (fn) => async (req, res, next) => {
//     try {
//         await fn(req, res, next);
        
//     } catch (error) {
//         res.status(error.status || 500).json({
//             message: error.message || "Internal Server Error",
//             success: false,
//         })
//     }
// }